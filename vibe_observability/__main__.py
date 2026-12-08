import argparse

from .mcp import serve

parser = argparse.ArgumentParser(description="Vibe Observability local sensor tools")
parser.add_argument("command", choices=["mcp"])
parser.parse_args()
serve()
