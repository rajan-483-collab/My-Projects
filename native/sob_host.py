"""Single Orders Bot - file helper for the Chrome extension (native messaging host).

Chrome starts this script by itself when the extension asks (no click, no folder window).
It works only inside the extension project folder (the folder above this one).

  {"cmd": "ping"}
  {"cmd": "merge", "folderL": "Slack_1 order_labels", "folderP": "slack_1 order_packing slips",
   "folderM": "slack order_merged"}
      -> reads <ext>/<folderL>/<order>-L*.pdf and <ext>/<folderP>/<order>-P*.pdf, matches them by order
         number and writes <ext>/<folderM>/<order>.pdf (label pages first, then packing slip pages).
         The merged folder is made when it is missing.
"""
import json
import os
import re
import struct
import sys
import traceback

EXT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PART = re.compile(r"^(.+?)-(L|P)(?:-(\d+))?\.pdf$", re.I)


def read_msg():
    head = sys.stdin.buffer.read(4)
    if len(head) < 4:
        return None
    (size,) = struct.unpack("<I", head)
    return json.loads(sys.stdin.buffer.read(size).decode("utf-8"))


def send_msg(obj):
    data = json.dumps(obj).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def inside(rel):
    """<ext>/<rel> - refuses names that leave the extension folder."""
    rel = str(rel or "").strip().replace("\\", "/")
    parts = [p for p in rel.split("/") if p]
    if not parts or any(p in (".", "..") or ":" in p for p in parts):
        raise ValueError(f"bad folder name: {rel!r}")
    path = os.path.abspath(os.path.join(EXT_DIR, *parts))
    if not path.startswith(EXT_DIR + os.sep):
        raise ValueError(f"bad folder name: {rel!r}")
    return path


def scan(folder, kind, groups):
    if not os.path.isdir(folder):
        raise FileNotFoundError(f'folder "{folder}" not found')
    for name in os.listdir(folder):
        m = PART.match(name)
        if m and m.group(2).upper() == kind and os.path.isfile(os.path.join(folder, name)):
            groups.setdefault(m.group(1), []).append((kind, int(m.group(3) or 1), name, os.path.join(folder, name)))


def merge(msg):
    from pypdf import PdfReader, PdfWriter
    dir_l, dir_p, dir_m = inside(msg.get("folderL")), inside(msg.get("folderP")), inside(msg.get("folderM"))
    groups = {}
    scan(dir_l, "L", groups)
    scan(dir_p, "P", groups)
    only = {str(k) for k in (msg.get("keys") or [])}
    os.makedirs(dir_m, exist_ok=True)
    results = []
    for key in sorted(groups):
        if only and key not in only:
            continue
        parts = sorted(groups[key], key=lambda x: (0 if x[0] == "L" else 1, x[1]))
        r = {"key": key, "label": [p[2] for p in parts if p[0] == "L"], "slip": [p[2] for p in parts if p[0] == "P"]}
        try:
            w = PdfWriter()
            for _, _, _, path in parts:
                for page in PdfReader(path, strict=False).pages:
                    w.add_page(page)
            out = os.path.join(dir_m, f"{key}.pdf")
            tmp = out + ".part"
            with open(tmp, "wb") as f:
                w.write(f)
            os.replace(tmp, out)
            r["merged"] = f"{key}.pdf"
        except Exception as e:  # one bad file must not stop the others
            r["error"] = str(e) or e.__class__.__name__
        results.append(r)
    return {"ok": True, "dir": dir_m, "results": results}


def main():
    if sys.platform == "win32":
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    msg = read_msg()
    if msg is None:
        return
    try:
        cmd = msg.get("cmd")
        if cmd == "ping":
            send_msg({"ok": True, "ext": EXT_DIR})
        elif cmd == "merge":
            send_msg(merge(msg))
        else:
            send_msg({"ok": False, "error": f"unknown command {cmd!r}"})
    except Exception as e:
        send_msg({"ok": False, "error": str(e) or e.__class__.__name__, "trace": traceback.format_exc()[-600:]})


if __name__ == "__main__":
    main()
