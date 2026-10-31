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
    normalized_words = [normalize_text(word.text) for word in usable_words]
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
                candidate_text += normalized_words[end_index - 1]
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

    def select_candidates(pool: list[_AnchorCandidate]) -> list[_AnchorCandidate]:
        if not pool:
            return []
        pool = sorted(pool, key=lambda item: (item.line_index, item.start_word, item.end_word))
        scores: list[float] = []
        predecessors: list[int | None] = []
        for index, candidate in enumerate(pool):
            best_score = candidate.confidence + 0.2
            best_predecessor: int | None = None
            for previous_index in range(index):
                previous = pool[previous_index]
                if (previous.line_index >= candidate.line_index
                        or previous.end_word > candidate.start_word
                        or previous.start_ms >= candidate.start_ms):
                    continue
                score = scores[previous_index] + candidate.confidence + 0.2
                if score > best_score:
                    best_score = score
                    best_predecessor = previous_index
            scores.append(best_score)
            predecessors.append(best_predecessor)
        cursor = max(range(len(pool)), key=lambda index: scores[index])
        selected: list[_AnchorCandidate] = []
        while cursor is not None:
            selected.append(pool[cursor])
            cursor = predecessors[cursor]
        return list(reversed(selected))

    selected = select_candidates(candidates)

    # Short phrases are safe only when exact and unambiguous in their local context.
    short_lines = [
        (line_index, normalize_text(str(line.get("text", ""))))
        for line_index, line in enumerate(lines)
        if 0 < len(normalize_text(str(line.get("text", "")))) < 4
    ]
    short_selected: list[_AnchorCandidate] = []
    for line_index, target in short_lines:
        previous = max((item for item in selected + short_selected if item.line_index < line_index),
                       default=None, key=lambda item: item.line_index)
        following = min((item for item in selected if item.line_index > line_index),
                        default=None, key=lambda item: item.line_index)
        lower = previous.end_word if previous else 0
        upper = following.start_word if following else len(usable_words)
        if any(other_index != line_index and other_target == target
               and (previous is None or other_index > previous.line_index)
               and (following is None or other_index < following.line_index)
               for other_index, other_target in short_lines):
            continue
        matches = []
        for start_index in range(lower, upper):
            candidate_text = ""
            for end_index in range(start_index + 1, upper + 1):
                candidate_text += normalized_words[end_index - 1]
                if candidate_text == target:
                    matches.append((start_index, end_index))
                    break
                if len(candidate_text) >= len(target):
                    break
        if len(matches) != 1:
            continue
        start_index, end_index = matches[0]
        start_ms = max(0, round(usable_words[start_index].start * 1000))
        if ((previous is not None and start_ms <= previous.start_ms)
                or (following is not None and start_ms >= following.start_ms)):
            continue
        if any(item.end_word > start_index and end_index > item.start_word
               for item in selected + short_selected):
            continue
        short_selected.append(_AnchorCandidate(
            line_index=line_index,
            start_word=start_index,
            end_word=end_index,
            start_ms=start_ms,
            end_ms=max(round(usable_words[start_index].start * 1000) + 120,
                       round(usable_words[end_index - 1].end * 1000)),
            text_similarity=1.0,
            word_probability=sum(max(0.0, min(1.0, usable_words[index].probability))
                                for index in range(start_index, end_index)) / (end_index - start_index),
        ))
        if short_selected[-1].word_probability < min_word_probability:
            short_selected.pop()
    selected = sorted(selected + short_selected, key=lambda item: item.line_index)
    if not selected:
        return []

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
