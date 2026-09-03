from __future__ import annotations

import unicodedata
from dataclasses import dataclass


@dataclass(frozen=True)
class TimedWord:
    text: str
    start: float
    end: float
    probability: float = 1.0


@dataclass(frozen=True)
class _AnchorCandidate:
    line_index: int
    start_word: int
    end_word: int
    start_ms: int
    end_ms: int
    text_similarity: float
    word_probability: float

    @property
    def confidence(self) -> float:
        return self.text_similarity * (0.75 + 0.25 * self.word_probability)


def normalize_text(value: str) -> str:
    normalized = unicodedata.normalize("NFKC", value).lower()
    return "".join(character for character in normalized if character.isalnum())


def _edit_distance(left: str, right: str) -> int:
    if not left:
        return len(right)
    if not right:
        return len(left)
    previous = list(range(len(right) + 1))
    for left_index, left_character in enumerate(left, start=1):
        current = [left_index]
        for right_index, right_character in enumerate(right, start=1):
            current.append(
                min(
                    current[-1] + 1,
                    previous[right_index] + 1,
                    previous[right_index - 1]
                    + (left_character != right_character),
                )
            )
        previous = current
    return previous[-1]


def similarity(left: str, right: str) -> float:
    longest = max(len(left), len(right), 1)
    return 1.0 - _edit_distance(left, right) / longest


def find_trusted_anchors(
    lines: list[dict],
    words: list[TimedWord],
    *,
    min_similarity: float = 0.82,
    min_word_probability: float = 0.35,
) -> list[dict]:
    """Find high-confidence lyric matches without forcing unmatched lines."""
    usable_words = [word for word in words if normalize_text(word.text)]
    if not usable_words:
        return []

    candidates: list[_AnchorCandidate] = []
    for line_index, line in enumerate(lines):
        target = normalize_text(str(line.get("text", "")))
        if len(target) < 4:
            continue

        minimum_length = max(2, round(len(target) * 0.55))
        maximum_length = max(8, round(len(target) * 1.8))
        line_candidates: list[_AnchorCandidate] = []
        for start_index in range(len(usable_words)):
            candidate_text = ""
            probabilities: list[float] = []
            for end_index in range(
                start_index + 1,
                min(len(usable_words), start_index + 36) + 1,
            ):
                word = usable_words[end_index - 1]
                candidate_text += normalize_text(word.text)
                probabilities.append(max(0.0, min(1.0, word.probability)))
                if len(candidate_text) < minimum_length:
                    continue
                if len(candidate_text) > maximum_length:
                    break

                text_similarity = similarity(target, candidate_text)
                word_probability = sum(probabilities) / len(probabilities)
                if (
                    text_similarity < min_similarity
                    or word_probability < min_word_probability
                ):
                    continue
                line_candidates.append(
                    _AnchorCandidate(
                        line_index=line_index,
                        start_word=start_index,
                        end_word=end_index,
                        start_ms=max(
                            0,
                            round(usable_words[start_index].start * 1000),
                        ),
                        end_ms=max(
                            round(usable_words[start_index].start * 1000) + 120,
                            round(word.end * 1000),
                        ),
                        text_similarity=text_similarity,
                        word_probability=word_probability,
                    )
                )

        candidates.extend(
            sorted(
                line_candidates,
                key=lambda item: (
                    item.confidence,
                    item.text_similarity,
                    -(item.end_word - item.start_word),
                ),
                reverse=True,
            )[:8]
        )

    if not candidates:
        return []

    candidates.sort(key=lambda item: (item.line_index, item.start_word, item.end_word))
    scores: list[float] = []
    predecessors: list[int | None] = []
    for index, candidate in enumerate(candidates):
        best_score = candidate.confidence + 0.2
        best_predecessor: int | None = None
        for previous_index in range(index):
            previous = candidates[previous_index]
            if (
                previous.line_index >= candidate.line_index
                or previous.end_word > candidate.start_word
                or previous.start_ms >= candidate.start_ms
            ):
                continue
            score = scores[previous_index] + candidate.confidence + 0.2
            if score > best_score:
                best_score = score
                best_predecessor = previous_index
        scores.append(best_score)
        predecessors.append(best_predecessor)

    cursor = max(range(len(candidates)), key=lambda index: scores[index])
    selected: list[_AnchorCandidate] = []
    while cursor is not None:
        selected.append(candidates[cursor])
        cursor = predecessors[cursor]
    selected.reverse()

    return [
        {
            "id": str(lines[candidate.line_index]["id"]),
            "lineIndex": candidate.line_index,
            "startMs": candidate.start_ms,
            "endMs": candidate.end_ms,
            "confidence": round(candidate.confidence, 4),
        }
        for candidate in selected
    ]
