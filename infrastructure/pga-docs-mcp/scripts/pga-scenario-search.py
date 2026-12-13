"""Read the Scenario E5 index and emit the documentation adapter hit format."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys

import numpy as np


def search(root, queries):
    # The model and index are local deployment data.
    sys.path.insert(0, str(root))
    from embed import Embedder

    database = root.parent / "workspaces/updated_branch/scenario-knowledge-base/rag/scenario.sqlite3"
    queries = [query.removeprefix("SCENARIO_MP5_RAG ") for query in queries]
    vectors = np.asarray(Embedder().embed(queries, kind="query"), dtype=np.float32)
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
        rows = db.execute("""
            SELECT s.path, s.part, c.id, c.embedding FROM sources s JOIN chunks c ON c.id=s.chunk_id
            WHERE c.embedding IS NOT NULL AND
                (s.path LIKE 'bookstack/%' OR s.path LIKE 'converted/archives/571-%')
        """).fetchall()
        if not rows:
            return []
        matrix = np.stack([np.frombuffer(row[3], dtype="<f4") for row in rows])
        selected, paths, chunks = [], set(), set()
        scores = np.max(matrix @ vectors.T, axis=1)
        for index in np.argsort(-scores):
            source, part, chunk_id, _ = rows[index]
            if source in paths or chunk_id in chunks:
                continue
            body, = db.execute("SELECT text FROM chunks WHERE id=?", (chunk_id,)).fetchone()
            if not body.strip():
                continue
            selected.append(dict(path=source, part=part, score=float(scores[index]),
                                 snippet=body.strip()[:750], section=None, date=None))
            paths.add(source)
            chunks.add(chunk_id)
            if len(selected) == 8:
                break
        return selected


if __name__ == "__main__":
    print(json.dumps(search(Path(sys.argv[1]).resolve(), sys.argv[2:]), ensure_ascii=True))
