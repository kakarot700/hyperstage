import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
INTEGRATIONS = HERE.parent.parent
REPO = INTEGRATIONS.parent
TESTDATA = INTEGRATIONS / "testdata"
sys.path.insert(0, str(HERE.parent))

SCENES = sorted(p.name.split(".")[0] for p in (TESTDATA / "scenes").glob("*.hyperstage.json"))


def load_scene(name: str):
    return json.loads((TESTDATA / "scenes" / f"{name}.hyperstage.json").read_text())


def load_golden(name: str):
    return json.loads((TESTDATA / "golden" / f"{name}.golden.json").read_text())


class Bridge:
    def __init__(self, scene_file: Path):
        pnpm = shutil.which("pnpm")
        if pnpm is None:
            raise RuntimeError("pnpm is required to start the HyperStage bridge")
        self.proc = subprocess.Popen(
            [pnpm, "exec", "tsx", str(INTEGRATIONS / "tools" / "run-bridge.ts"), str(scene_file), "0", "90"],
            cwd=str(REPO), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        line = self.proc.stdout.readline().strip()
        if not line.startswith("READY "):
            err = self.proc.stderr.read() if self.proc.poll() is not None else ""
            raise RuntimeError(f"bridge failed to start: {line!r} {err}")
        self.url = line.split(" ", 1)[1]

    def stop(self) -> None:
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(10)
            except subprocess.TimeoutExpired:
                self.proc.kill()


@pytest.fixture()
def bridge_factory():
    started = []

    def start(name: str = "coverage") -> Bridge:
        b = Bridge(TESTDATA / "scenes" / f"{name}.hyperstage.json")
        started.append(b)
        return b

    yield start
    for b in started:
        b.stop()
