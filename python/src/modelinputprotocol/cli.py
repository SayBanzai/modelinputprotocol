"""CLI for the zero-dependency Python MIP v0.1 SDK."""

from __future__ import annotations

import json
import sys

from .protocol import connect_mip_process, run_mip_conformance


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if not args or args[0] in ("-h", "--help", "help"):
        sys.stdout.write(
            "Model Input Protocol (MIP v0.1) Python CLI\n"
            "Usage:\n"
            "  python3 -m modelinputprotocol conformance [--framed] -- <cmd> [args...]\n"
        )
        return 0
    if args[0] == "conformance":
        rest = args[1:]
        if "--" in rest:
            sep = rest.index("--")
            flags, target = rest[:sep], rest[sep + 1 :]
        else:
            flags, target = [], rest
        if not target:
            sys.stderr.write("Missing host command after `--`.\n")
            return 2
        framed = "--framed" in flags
        with connect_mip_process(target, framed=framed) as client:
            report = run_mip_conformance(client)
        sys.stdout.write(json.dumps(report, indent=2) + "\n")
        return 0 if report["conformant"] else 1
    sys.stderr.write(f'Unknown subcommand "{args[0]}".\n')
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
