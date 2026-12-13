"""Read the existing Publication vector index and return bounded, attributed evidence."""
import argparse
from contextlib import closing
import json
from pathlib import Path
import re
import runpy
import sqlite3
import sys

import numpy as np


def words(value):
    return set(re.findall(r"[^\W\d_]{3,}", value.casefold()))


def select_excerpt(chunk, terms):
    header = re.match(r"(?s)\A---\s*\n(.*?)\n---\s*\n", chunk)
    date = re.search(r"(?im)^(?:date|updated|published):\s*['\"]?(\d{4}-\d{2}-\d{2})\b", header[1]) if header else None
    lines = [line.strip() for line in (chunk[header.end():] if header else chunk).splitlines() if line.strip()]
    if not lines:
        return "", 0, None, None
    windows = ["\n".join(lines[index:index + 4])[:750] for index in range(len(lines))]
    start = max(range(len(windows)), key=lambda index: len(words(windows[index]) & terms))
    section = next((line.lstrip("# ").strip()[:200] for line in reversed(lines[:start + 1])
                    if re.match(r"^#{1,6}\s+\S", line)), None)
    return windows[start], len(words(windows[start]) & terms), section, date[1] if date else None


def search(root, queries):
    sys.path.insert(0, str(root))
    from embed import Embedder

    vectors = np.asarray(Embedder().embed(queries), dtype=np.float32)
    terms = words(" ".join(queries))
    index = root / "publication.sqlite3"
    with closing(sqlite3.connect(index.as_uri() + "?mode=ro", uri=True)) as db:
        rows = db.execute("SELECT path, part, embedding FROM chunks WHERE lower(path) LIKE '%.md'").fetchall()
        if not rows:
            raise ValueError("Publication contains no Markdown vectors.")
        matrix = np.stack([np.frombuffer(blob, dtype="<f4") for _, _, blob in rows])
        ranked = []
        for vector in vectors:
            scores = matrix @ vector
            hits = []
            for slot in np.argsort(-scores)[:48]:
                source, part, _ = rows[slot]
                chunk, = db.execute("SELECT text FROM chunks WHERE path=? AND part=?", (source, part)).fetchone()
                snippet, match_count, section, date = select_excerpt(chunk, terms)
                if snippet:
                    rank = float(scores[slot]) + 0.009 * min(match_count, 10)
                    hits.append((rank, dict(path=source, part=part, score=float(scores[slot]),
                                            snippet=snippet, section=section, date=date)))
            ranked.append(iter(hit for _, hit in sorted(hits, key=lambda item: item[0], reverse=True)))

    selected = []
    paths = set()
    excerpts = set()
    while ranked and len(selected) < 4:
        for ranking in ranked[:]:
            hit = next((candidate for candidate in ranking
                        if candidate["path"] not in paths
                        and " ".join(candidate["snippet"].casefold().split()) not in excerpts), None)
            if not hit:
                ranked.remove(ranking)
                continue
            selected.append(hit)
            paths.add(hit["path"])
            excerpts.add(" ".join(hit["snippet"].casefold().split()))
            if len(selected) == 4:
                break
    return selected


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("query", nargs="+")
    args = parser.parse_args()
    if len(args.query) > 2:
        parser.error("Provide at most two search queries.")
    if any(query.startswith("SCENARIO_MP5_RAG ") for query in args.query):
        search = runpy.run_path(str(Path(__file__).with_name("pga-scenario-search.py")))["search"]
    print(json.dumps(search(args.root.resolve(), args.query), ensure_ascii=True))

