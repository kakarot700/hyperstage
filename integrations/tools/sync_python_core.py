"""Vendors integrations/python/hyperstage_core into the Blender add-on and the Unreal plugin (both
must be self-contained to install). Run after editing the core; `--check` fails if a copy drifted."""
import filecmp
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "python" / "hyperstage_core"
TARGETS = [
    ROOT / "blender" / "hyperstage_blender" / "hyperstage_core",
    ROOT / "unreal" / "HyperStage" / "Content" / "Python" / "hyperstage_core",
]


def files(folder: Path):
    return sorted(p.name for p in folder.glob("*.py"))


def main() -> int:
    check = "--check" in sys.argv
    drift = []
    for target in TARGETS:
        if check:
            if not target.is_dir() or files(target) != files(SOURCE) or any(not filecmp.cmp(SOURCE / f, target / f, shallow=False) for f in files(SOURCE)):
                drift.append(str(target))
            continue
        if target.exists():
            shutil.rmtree(target)
        target.mkdir(parents=True)
        for name in files(SOURCE):
            shutil.copy2(SOURCE / name, target / name)
        print(f"synced {target.relative_to(ROOT)}")
    if drift:
        print("out of date: " + ", ".join(drift))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
