import base64
import json
import os
import pickletools
import re
import shutil
import subprocess
import sys
import traceback
from math import gcd
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
from scipy.signal import resample_poly
from transformers import AutoModelForMaskedLM, AutoTokenizer

from AR.models.t2s_lightning_module import Text2SemanticLightningModule
from feature_extractor.cnhubert import CNHubert
from module.mel_processing import spectrogram_torch
from module.models import SynthesizerTrn
from text import cleaned_text_to_sequence
from text.cleaner import clean_text
from utils import HParams


ENGLISH = re.compile(r"([a-zA-Z]+(?: [a-zA-Z]+)*)")
MODEL_VERSION = "v2"
FFMPEG = os.environ.get("FFMPEG_PATH") or shutil.which("ffmpeg") or "ffmpeg"
CREATE_NO_WINDOW = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0


def load_pronunciations(runtime: Path) -> None:
    """Register whole-phrase readings in the existing Chinese frontend."""
    from text import chinese2
    from text.g2pw.g2pw import pp_dict

    default_path = Path(__file__).with_name("silverwolf-pronunciations.json")
    local_path = Path(os.environ.get("SILVERWOLF_PRONUNCIATIONS") or
                      runtime.parent / default_path.name)
    entries = {}
    for path in (default_path, local_path):
        if path == local_path and path != default_path and not path.exists():
            continue
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        if not isinstance(data, dict):
            raise ValueError(f"Expected a pronunciation object in {path.name}")
        for phrase, syllables in data.items():
            if (not re.fullmatch(r"[\u4e00-\u9fa5]{2,}", phrase)
                    or not isinstance(syllables, list) or len(syllables) != len(phrase)
                    or any(not isinstance(s, str) or not re.fullmatch(r"[a-z]+[1-5]", s)
                           or s[:-1] not in chinese2.pinyin_to_symbol_map for s in syllables)):
                raise ValueError(f"Invalid whole-phrase pronunciation in {path.name}: {phrase!r}")
        entries.update(data)
    for phrase, syllables in entries.items():
        chinese2.psg.dt.add_word(phrase, tag="nz")
        pp_dict[phrase] = syllables


def check_dictionary_caches(text_dir: Path) -> None:
    executable_ops = {
        "GLOBAL", "STACK_GLOBAL", "REDUCE", "EXT1", "EXT2", "EXT4", "BUILD",
        "OBJ", "INST", "NEWOBJ", "NEWOBJ_EX", "PERSID", "BINPERSID",
    }
    for path in text_dir.rglob("*.pickle"):
        if any(op.name in executable_ops for op, _, _ in pickletools.genops(path.read_bytes())):
            raise ValueError(f"Expected a plain dictionary cache: {path.name}")


def resample(wav, rate, target):
    divisor = gcd(rate, target)
    return resample_poly(wav, target // divisor, rate // divisor).astype(np.float32)


class ChatOpsVoice:
    @torch.inference_mode()
    def __init__(self, runtime: Path):
        check_dictionary_caches(runtime / "engine" / "text")
        load_pronunciations(runtime)
        self.device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        role = runtime / "tune_trained_model" / "silver_wolf"
        base = runtime / "pretrained_models"
        bert_path = base / "chinese-roberta-wwm-ext-large"
        with torch.serialization.safe_globals([HParams]):
            sovits = torch.load(role / "silver_wolf_e8_s216.pth", map_location="cpu", weights_only=True)
        gpt = torch.load(role / "silver_wolf-e15.ckpt", map_location="cpu", weights_only=True)
        data = sovits["config"].data
        self.rate = data.sampling_rate
        model = dict(sovits["config"].model.items())
        model.update(version=MODEL_VERSION, semantic_frame_rate="25hz")
        synthesizer = SynthesizerTrn(
            data.filter_length // 2 + 1,
            sovits["config"].train.segment_size // data.hop_length,
            n_speakers=data.n_speakers,
            **model,
        )
        missing, unexpected = synthesizer.load_state_dict(sovits["weight"], strict=False)
        if any(not key.startswith("enc_q.") for key in missing) or unexpected:
            raise ValueError("Incompatible acoustic weights")
        self.synthesizer = synthesizer.eval().to(self.device)
        self.decoder = Text2SemanticLightningModule(gpt["config"], "test", is_train=False)
        self.decoder.load_state_dict(gpt["weight"])
        self.decoder.eval().to(self.device)
        self.top_k = gpt["config"]["inference"]["top_k"]
        self.limit = 50 * gpt["config"]["data"]["max_sec"]

        hubert = CNHubert(str(base / "chinese-hubert-base")).eval().to(device=self.device, dtype=torch.float32)
        self.tokenizer = AutoTokenizer.from_pretrained(bert_path, local_files_only=True)
        self.bert = AutoModelForMaskedLM.from_pretrained(bert_path, local_files_only=True).eval()
        self.bert.to(device=self.device, dtype=torch.float32)

        refs = role / "reference_audio"
        reference = next(
            line.split("|", 2) for line in (refs / "transcript.txt").read_text(encoding="utf-8").splitlines()
            if line.startswith("2.wav|")
        )
        name, language, text = reference
        wave, sample_rate = sf.read(refs / name, dtype="float32", always_2d=True)
        mono = wave.mean(axis=1)
        speech = torch.from_numpy(resample(mono, sample_rate, 16000)).unsqueeze(0).to(self.device)
        ssl = hubert.model(speech).last_hidden_state.transpose(1, 2)
        self.prompt = self.synthesizer.extract_latent(ssl)[0, 0].unsqueeze(0)
        reference_wave = torch.from_numpy(resample(mono, sample_rate, self.rate)).unsqueeze(0).to(self.device)
        self.spectrum = spectrogram_torch(
            reference_wave, data.filter_length, self.rate, data.hop_length, data.win_length
        )
        self.prompt_phones, self.prompt_bert = self.text_features([(text, language)])

    def text_features(self, segments):
        phonemes = []
        features = []
        for text, lang in segments:
            if not text.strip():
                continue
            phones, char_lengths, normalized = clean_text(text.strip(), lang, MODEL_VERSION)
            if not phones:
                continue
            phonemes.extend(cleaned_text_to_sequence(phones, MODEL_VERSION))
            if lang == "en":
                features.append(torch.zeros((1024, len(phones)), device=self.device))
                continue
            inputs = self.tokenizer(normalized, return_tensors="pt").to(self.device)
            chars = self.bert(**inputs, output_hidden_states=True).hidden_states[-3][0, 1:-1]
            if chars.shape[0] != len(char_lengths):
                raise ValueError("BERT token count differs from phoneme mapping")
            lengths = torch.tensor(char_lengths, device=self.device)
            features.append(chars.repeat_interleave(lengths, dim=0).T)
        return phonemes, torch.cat(features, dim=1)

    @torch.inference_mode()
    def synthesize(self, text: str, speech_rate: float = 1.0) -> bytes:
        segments = [(part, "en" if idx % 2 else "zh") for idx, part in enumerate(ENGLISH.split(text))]
        phones, target_bert = self.text_features(segments)
        sequence = torch.tensor([self.prompt_phones + phones], device=self.device)
        lengths = torch.tensor([sequence.shape[-1]], device=self.device)
        combined = torch.cat([self.prompt_bert, target_bert], dim=1).unsqueeze(0)
        semantic, count = self.decoder.model.infer_panel(
            sequence, lengths, self.prompt, combined, top_k=self.top_k, early_stop_num=self.limit
        )
        target = torch.tensor([phones], device=self.device)
        wave = self.synthesizer.decode(semantic[:, -count:].unsqueeze(0), target, self.spectrum, speed=speech_rate)
        wave = wave[0, 0].float().cpu().numpy()
        peak = float(np.max(np.abs(wave)))
        if not np.isfinite(wave).all() or peak < 0.01:
            raise ValueError("Generated audio is silent or invalid")
        pcm = (wave * (0.85 / peak)).astype("<f4").tobytes()
        return subprocess.run(
            [FFMPEG, "-nostdin", "-loglevel", "error", "-f", "f32le", "-ar", str(self.rate),
             "-ac", "1", "-i", "pipe:0", "-c:a", "libmp3lame", "-b:a", "96k", "-f", "mp3", "pipe:1"],
            input=pcm, stdout=subprocess.PIPE, check=True, timeout=10, creationflags=CREATE_NO_WINDOW,
        ).stdout


def main():
    # Vendor diagnostics belong on stderr; stdout is reserved for one JSON line per request.
    with os.fdopen(os.dup(sys.stdout.fileno()), "wb") as replies:
        os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
        voice = None
        for line in sys.stdin.buffer:
            try:
                request = json.loads(line)
                text = request["text"]
                if voice is None:
                    voice = ChatOpsVoice(Path.cwd())
                result = {"ready": True}
                if text is not None:
                    audio = voice.synthesize(text, request.get("speech_rate", 1.0))
                    result["audio"] = base64.b64encode(audio).decode("ascii")
            except Exception:
                traceback.print_exc()
                result = {"error": True}
            replies.write(json.dumps(result, separators=(",", ":")).encode("ascii") + b"\n")
            replies.flush()


if __name__ == "__main__":
    main()
