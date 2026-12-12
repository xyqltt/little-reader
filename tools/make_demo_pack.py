# -*- coding: utf-8 -*-
"""Build the demo content pack: original text + synthesized narration + PDF + zip.

Output:
    dist/demo-pack.razp     the pack itself
    dist/index.json         a one-entry pack index
    dist/site/              the extracted site, ready for `python tools/serve.py`

Windows-only: narration uses System.Speech (SAPI). No third-party assets.
"""
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import wave
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, "app")
DIST = os.path.join(ROOT, "dist")
SITE = os.path.join(DIST, "site")
BUILD = os.path.join(DIST, "build")
PACK = os.path.join(DIST, "demo-pack.razp")

VOICE = "Microsoft Zira Desktop"
RATE = -1                      # slightly slower than default
GAP = 0.35                     # silence between sentences (seconds)

# All text below is original (CC0). Nothing here comes from a published reader.
PAGES = [
    [
        "Mia found a red kite in the grass.",
        "The kite had a long, bright tail.",
        "She carried it to the top of the hill.",
        "The wind pulled the string from her hand.",
    ],
    [
        "The kite climbed high into the sky.",
        "It danced over the apple trees.",
        "A crow sat on the fence and watched.",
        "Mia laughed and ran after it.",
    ],
    [
        "Then the wind grew quiet.",
        "The kite floated down, slow and soft.",
        "Mia caught it just before the pond.",
        "Tomorrow, she will fly it again.",
    ],
]

PS_SPEAK = r"""
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice('{voice}')
$s.Rate = {rate}
$s.Volume = 100
$s.SetOutputToWaveFile('{path}')
$s.Speak('{text}')
$s.Dispose()
"""


def speak(text, path):
    script = PS_SPEAK.format(voice=VOICE, rate=RATE, path=path.replace("'", "''"), text=text.replace("'", "''"))
    subprocess.run(["powershell", "-NoProfile", "-Command", script], check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def build_audio(sentences, out_path):
    """Synthesize each sentence, concatenate into one WAV, return [{start,end}]."""
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    clips = []
    for i, text in enumerate(sentences):
        piece = os.path.join(DIST, "_tts", f"s{i:02d}.wav")
        os.makedirs(os.path.dirname(piece), exist_ok=True)
        speak(text, piece)
        with wave.open(piece, "rb") as f:
            clips.append((f.getparams(), f.readframes(f.getnframes())))

    params = clips[0][0]
    for p, _ in clips:
        if (p.nchannels, p.sampwidth, p.framerate) != (params.nchannels, params.sampwidth, params.framerate):
            raise SystemExit("SAPI output parameters differ between sentences")

    gap_frames = int(params.framerate * GAP)
    gap = b"\x00" * gap_frames * params.nchannels * params.sampwidth

    times, cursor = [], 0.0
    with wave.open(out_path, "wb") as out:
        out.setnchannels(params.nchannels)
        out.setsampwidth(params.sampwidth)
        out.setframerate(params.framerate)
        for index, (_, frames) in enumerate(clips):
            start = cursor
            duration = len(frames) / (params.framerate * params.nchannels * params.sampwidth)
            times.append({"start": round(start, 3), "end": round(start + duration, 3)})
            out.writeframes(frames)
            if index != len(clips) - 1:
                out.writeframes(gap)
            cursor = start + duration + GAP
    return times, cursor


def build_pdf(pages, out_path):
    """Render the pages and return the line table used for tap hit-testing.

    Lines and per-word boxes come from the PDF itself (PyMuPDF), normalized to
    0..1 of the page box. Measuring them here instead of in the browser keeps
    the hit boxes identical on every platform and font fallback.
    """
    import fitz
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    doc = fitz.open()
    tables = []
    for number, lines in enumerate(pages, start=1):
        page = doc.new_page(width=612, height=792)
        page.insert_text((72, 90), f"Page {number}", fontsize=12, fontname="helv", color=(0.55, 0.58, 0.55))
        box = fitz.Rect(72, 120, 540, 700)
        page.insert_textbox(box, "\n".join(lines), fontsize=22, fontname="helv", align=0, lineheight=1.6)
        width, height = page.rect.width, page.rect.height
        grouped = {}
        for x0, y0, x1, y1, word, block, line, _ in page.get_text("words"):
            grouped.setdefault((block, line), []).append((x0, y0, x1, y1, word))
        table = []
        for _, words in sorted(grouped.items(), key=lambda kv: (kv[1][0][1], kv[1][0][0])):
            words.sort(key=lambda w: w[0])
            table.append({
                "b": [round(min(w[0] for w in words) / width, 5),
                      round(min(w[1] for w in words) / height, 5),
                      round(max(w[2] for w in words) / width, 5),
                      round(max(w[3] for w in words) / height, 5)],
                "t": " ".join(w[4] for w in words),
                "w": [[w[4], round(w[0] / width, 5), round(w[2] / width, 5)] for w in words],
            })
        tables.append(table)
    doc.save(out_path)
    doc.close()
    return tables


def copy_app(target):
    os.makedirs(target, exist_ok=True)
    for name in os.listdir(APP):
        src = os.path.join(APP, name)
        dst = os.path.join(target, name)
        if os.path.isdir(src):
            shutil.copytree(src, dst, dirs_exist_ok=True)
        else:
            shutil.copy2(src, dst)
    for name in ("reader-audio.js", "sentence-geometry.js"):
        shutil.copy2(os.path.join(ROOT, "src", name), os.path.join(target, name))


def main():
    for path in (DIST,):
        shutil.rmtree(path, ignore_errors=True)
    os.makedirs(SITE, exist_ok=True)
    os.makedirs(BUILD, exist_ok=True)

    sentences = [text for page in PAGES for text in page]
    wav_path = os.path.join(BUILD, "api", "audio", "demo.wav")
    times, duration = build_audio(sentences, wav_path)
    print(f"audio  : {os.path.getsize(wav_path)/1024:.0f} KB, {duration:.1f}s")

    pdf_path = os.path.join(BUILD, "api", "pdf", "demo-01.pdf")
    line_tables = build_pdf(PAGES, pdf_path)
    print(f"pdf    : {os.path.getsize(pdf_path)/1024:.0f} KB")

    # Manifest: one book, sentence table carries page + start/end in seconds.
    page_of = []
    for number, page in enumerate(PAGES, start=1):
        page_of += [number] * len(page)
    rows = []
    for text, page, span in zip(sentences, page_of, times):
        rows.append({"page": page, "start": span["start"], "end": span["end"], "text": text})

    book = {
        "book_id": "demo-01",
        "title": "Mia and the Red Kite",
        "level": "DEMO",
        "page_count": len(PAGES),
        "pdf": "/api/pdf/demo-01.pdf",
        "pages": [{"n": i + 1, "sentences": page, "lines": line_tables[i]} for i, page in enumerate(PAGES)],
        "audio": {
            "whole_book": {"url": "/api/audio/demo.wav", "duration": round(duration, 3)},
            "sentences": rows,
        },
    }
    manifest = {"version": 1, "book": book}

    www = os.path.join(BUILD, "www")
    copy_app(www)
    with open(os.path.join(BUILD, "book.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)

    # Pack = zip of www/ (web layer) + manifest + api/ (content)
    with zipfile.ZipFile(PACK, "w", zipfile.ZIP_DEFLATED) as z:
        for base, _, files in os.walk(BUILD):
            for name in files:
                full = os.path.join(base, name)
                z.write(full, os.path.relpath(full, BUILD).replace(os.sep, "/"))
    print(f"pack   : {PACK} {os.path.getsize(PACK)/1024:.0f} KB")

    # Extracted site = what the app sees after installing the pack
    with zipfile.ZipFile(PACK) as z:
        z.extractall(SITE)
    www_site = os.path.join(SITE, "www")
    for name in os.listdir(www_site):
        src = os.path.join(www_site, name)
        dst = os.path.join(SITE, name)
        if os.path.isdir(src):
            shutil.copytree(src, dst, dirs_exist_ok=True)
        else:
            shutil.copy2(src, dst)
    shutil.rmtree(www_site)

    digest = hashlib.sha256(open(PACK, "rb").read()).hexdigest()
    index = {
        "version": 1,
        "packs": [{
            "pack_id": "demo",
            "level": "DEMO",
            "name": "Demo pack (original text)",
            "version": "1",
            "bytes": os.path.getsize(PACK),
            "url": "/demo-pack.razp",
            "sha256": digest,
        }],
    }
    with open(os.path.join(DIST, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=2)
    print(f"sha256 : {digest}")
    print(f"site   : {SITE}")


if __name__ == "__main__":
    if not sys.platform.startswith("win"):
        raise SystemExit("demo pack generation uses Windows SAPI; run it on Windows")
    main()
