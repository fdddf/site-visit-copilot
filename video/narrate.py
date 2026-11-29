"""Generate the voice-over with Kokoro, and work out when each scene starts.

    /path/to/kokoro/python video/narrate.py

Reads narration.json, the only place where the text is kept. Writes to out/video (not committed):
  voice/<id>.wav, voiceover-5min.wav, voiceover-2min.wav, timing.json, captions-5min.srt, captions-2min.srt
"hold" is the silence after a segment, for transitions or for sound from the app itself.
Segments with "cut2" are also used in the short version. There, "cut2hold" replaces their hold and "cut2text" their text.
"""
import hashlib
import json
import re
from pathlib import Path

import numpy as np
import soundfile as sf
from kokoro import KPipeline

SAMPLE_RATE, FPS = 24_000, 30
HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "out" / "video"


def clock(seconds: float) -> str:
    ms = round(seconds * 1000)
    return f"{ms // 3_600_000:02}:{ms // 60_000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"


def voice(pipeline: KPipeline, script: dict, seg: dict) -> tuple[np.ndarray, list[dict]]:
    key = hashlib.sha1(f"{script['voice']}|{script['speed']}|{seg['text']}".encode()).hexdigest()[:12]
    wav, meta = OUT / "voice" / f"{seg['id']}.wav", OUT / "voice" / f"{seg['id']}.json"
    if wav.exists() and meta.exists() and (saved := json.loads(meta.read_text()))["key"] == key:
        return sf.read(wav, dtype="float32")[0], saved["words"]
    chunks, words, offset = [], [], 0.0
    for result in pipeline(seg["text"], voice=script["voice"], speed=script["speed"]):
        audio = result.audio.numpy()
        for token in result.tokens or []:
            if token.start_ts is not None:
                end = token.end_ts or token.start_ts
                words.append({"text": token.text + token.whitespace, "start": offset + token.start_ts, "end": offset + end})
        chunks.append(audio)
        offset += len(audio) / SAMPLE_RATE
    audio = np.concatenate(chunks)
    sf.write(wav, audio, SAMPLE_RATE)
    meta.write_text(json.dumps({"key": key, "words": words}))
    return audio, words


def captions(words: list[dict], start: float) -> list[tuple[float, float, str]]:
    """Short lines that end at punctuation where possible."""
    lines, line = [], []
    for i, word in enumerate(words):
        line.append(word)
        text = "".join(w["text"] for w in line)
        # "A.I." is spoken as one word, so its dots don't end a sentence.
        ends = bool(re.search(r"[.!?:]$", text.strip())) and not re.search(r"\b[A-Z]\.([A-Z]\.)*$", text.strip())
        next_is_mark = i + 1 < len(words) and not re.search(r"\w", words[i + 1]["text"])
        if not next_is_mark and (ends or len(text) > 60 or (len(text) > 35 and text.strip().endswith(",")) or i == len(words) - 1):
            lines.append((start + line[0]["start"], start + line[-1]["end"], text.strip()))
            line = []
    return lines


def main() -> None:
    script = json.loads((HERE / "narration.json").read_text())
    (OUT / "voice").mkdir(parents=True, exist_ok=True)
    pipeline = KPipeline(lang_code=script["voice"][0], repo_id="hexgrad/Kokoro-82M")
    timing = {}
    for name, segments in (("5min", script["segments"]), ("2min", [s for s in script["segments"] if s.get("cut2")])):
        track, rows, subtitles, at = [], [], [], 0.0
        for seg in segments:
            if name == "2min" and "cut2text" in seg:
                seg = {**seg, "id": f"{seg['id']}_short", "text": seg["cut2text"]}
            audio, words = voice(pipeline, script, seg)
            hold = seg.get("cut2hold", seg["hold"]) if name == "2min" else seg["hold"]
            # Whole frames, so the scenes never drift away from the sound.
            frames = round((len(audio) / SAMPLE_RATE + hold) * FPS)
            samples = frames * SAMPLE_RATE // FPS
            track.append(np.pad(audio, (0, max(0, samples - len(audio))))[:samples])
            subtitles += captions(words, at)
            rows.append({"id": seg["id"], "start": round(at, 2), "startFrame": round(at * FPS), "frames": frames,
                         "voiceSeconds": round(len(audio) / SAMPLE_RATE, 2), "hold": hold})
            at += frames / FPS
        sf.write(OUT / f"voiceover-{name}.wav", np.concatenate(track), SAMPLE_RATE)
        (OUT / f"captions-{name}.srt").write_text(
            "\n".join(f"{i}\n{clock(a)} --> {clock(b)}\n{text}\n" for i, (a, b, text) in enumerate(subtitles, 1)))
        timing[name] = {"totalSeconds": round(at, 2), "totalFrames": round(at * FPS), "segments": rows}
        print(f"\n{name}: {int(at // 60)}:{at % 60:05.2f}")
        for r in rows:
            print(f"  {int(r['start'] // 60)}:{r['start'] % 60:05.2f}  {r['id']:<12} voice {r['voiceSeconds']:5.1f}s + {r['hold']}s")
    (OUT / "timing.json").write_text(json.dumps({"fps": FPS, **timing}, indent=1) + "\n")


if __name__ == "__main__":
    main()
