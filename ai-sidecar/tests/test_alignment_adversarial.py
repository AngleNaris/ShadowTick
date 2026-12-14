"""Adversarial regression suite and quantitative before/after benchmark for lyric alignment."""
from __future__ import annotations

from dataclasses import dataclass
import time
import unicodedata
import unittest

from shadowtick_ai.matching import (
    TimedWord,
    align_lyrics_with_words,
    find_trusted_anchors,
)
from shadowtick_ai.phonetics import encode_text_units, preprocess_lyric_line


# --- Exact Legacy Baseline (HEAD f70bab8 before upgrade) for deterministic head-to-head comparison ---

def _legacy_normalize_text(value: str) -> str:
    normalized = unicodedata.normalize("NFKC", value).lower()
    return "".join(character for character in normalized if character.isalnum())


def _legacy_edit_distance(left: str, right: str) -> int:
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
                    previous[right_index - 1] + (left_character != right_character),
                )
            )
        previous = current
    return previous[-1]


def _legacy_similarity(left: str, right: str) -> float:
    longest = max(len(left), len(right), 1)
    return 1.0 - _legacy_edit_distance(left, right) / longest


@dataclass(frozen=True)
class _LegacyCandidate:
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


def legacy_find_trusted_anchors(
    lines: list[dict],
    words: list[TimedWord],
    *,
    min_similarity: float = 0.82,
    min_word_probability: float = 0.35,
) -> list[dict]:
    usable_words = [word for word in words if _legacy_normalize_text(word.text)]
    normalized_words = [_legacy_normalize_text(word.text) for word in usable_words]
    if not usable_words:
        return []

    candidates: list[_LegacyCandidate] = []
    for line_index, line in enumerate(lines):
        target = _legacy_normalize_text(str(line.get("text", "")))
        if len(target) < 4:
            continue
        minimum_length = max(2, round(len(target) * 0.55))
        maximum_length = max(8, round(len(target) * 1.8))
        line_candidates: list[_LegacyCandidate] = []
        for start_index in range(len(usable_words)):
            candidate_text = ""
            probabilities: list[float] = []
            for end_index in range(start_index + 1, min(len(usable_words), start_index + 36) + 1):
                word = usable_words[end_index - 1]
                candidate_text += normalized_words[end_index - 1]
                probabilities.append(max(0.0, min(1.0, word.probability)))
                if len(candidate_text) < minimum_length:
                    continue
                if len(candidate_text) > maximum_length:
                    break
                text_similarity = _legacy_similarity(target, candidate_text)
                word_probability = sum(probabilities) / len(probabilities)
                if text_similarity < min_similarity or word_probability < min_word_probability:
                    continue
                line_candidates.append(
                    _LegacyCandidate(
                        line_index=line_index,
                        start_word=start_index,
                        end_word=end_index,
                        start_ms=max(0, round(usable_words[start_index].start * 1000)),
                        end_ms=max(round(usable_words[start_index].start * 1000) + 120, round(word.end * 1000)),
                        text_similarity=text_similarity,
                        word_probability=word_probability,
                    )
                )
        candidates.extend(
            sorted(
                line_candidates,
                key=lambda item: (item.confidence, item.text_similarity, -(item.end_word - item.start_word)),
                reverse=True,
            )[:8]
        )

    def select_candidates(pool: list[_LegacyCandidate]) -> list[_LegacyCandidate]:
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
        cursor: int | None = max(range(len(pool)), key=lambda index: scores[index])
        selected_items: list[_LegacyCandidate] = []
        while cursor is not None:
            selected_items.append(pool[cursor])
            cursor = predecessors[cursor]
        return list(reversed(selected_items))

    selected = select_candidates(candidates)
    short_lines = [
        (line_index, _legacy_normalize_text(str(line.get("text", ""))))
        for line_index, line in enumerate(lines)
        if 0 < len(_legacy_normalize_text(str(line.get("text", "")))) < 4
    ]
    short_selected: list[_LegacyCandidate] = []
    for line_index, target in short_lines:
        previous = max((item for item in selected + short_selected if item.line_index < line_index), default=None, key=lambda item: item.line_index)
        following = min((item for item in selected if item.line_index > line_index), default=None, key=lambda item: item.line_index)
        lower = previous.end_word if previous else 0
        upper = following.start_word if following else len(usable_words)
        if any(
            other_index != line_index
            and other_target == target
            and (previous is None or other_index > previous.line_index)
            and (following is None or other_index < following.line_index)
            for other_index, other_target in short_lines
        ):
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
        if (previous is not None and start_ms <= previous.start_ms) or (following is not None and start_ms >= following.start_ms):
            continue
        if any(item.end_word > start_index and end_index > item.start_word for item in selected + short_selected):
            continue
        short_selected.append(
            _LegacyCandidate(
                line_index=line_index,
                start_word=start_index,
                end_word=end_index,
                start_ms=start_ms,
                end_ms=max(round(usable_words[start_index].start * 1000) + 120, round(usable_words[end_index - 1].end * 1000)),
                text_similarity=1.0,
                word_probability=sum(max(0.0, min(1.0, usable_words[index].probability)) for index in range(start_index, end_index)) / (end_index - start_index),
            )
        )
        if short_selected[-1].word_probability < min_word_probability:
            short_selected.pop()
    selected = sorted(selected + short_selected, key=lambda item: item.line_index)
    return [
        {
            "id": str(lines[c.line_index]["id"]),
            "lineIndex": c.line_index,
            "startMs": c.start_ms,
            "endMs": c.end_ms,
            "confidence": round(c.confidence, 4),
        }
        for c in selected
    ]


@dataclass(frozen=True)
class BenchmarkScenario:
    name: str
    duration_ms: int
    lines: list[dict]
    words: list[TimedWord]
    # Ground truth id -> (true_start_ms, true_end_ms), or None for unsung/metadata lines
    expected: dict[str, tuple[int, int] | None]


def build_adversarial_scenarios() -> list[BenchmarkScenario]:
    scenarios: list[BenchmarkScenario] = []

    # 1. Traditional vs Simplified & CJK Variant Glyphs
    scenarios.append(
        BenchmarkScenario(
            name="trad_simp_variants",
            duration_ms=26_000,
            lines=[
                {"id": "ts1", "text": "願我成為妳的星辰"},
                {"id": "ts2", "text": "夜裡長髮隨風飄散"},
                {"id": "ts3", "text": "時間會替我回答"},
                {"id": "ts4", "text": "愛與夢的邊界線"},
            ],
            words=[
                TimedWord("愿我", 2.0, 2.8, 0.91),
                TimedWord("成为你的星辰", 2.8, 5.2, 0.93),
                TimedWord("夜里长发", 6.0, 7.6, 0.89),
                TimedWord("随风飘散", 7.6, 9.8, 0.90),
                TimedWord("时间会替我回答", 11.0, 14.4, 0.94),
                TimedWord("爱与梦的边界线", 15.5, 19.2, 0.92),
            ],
            expected={
                "ts1": (2_000, 5_200),
                "ts2": (6_000, 9_800),
                "ts3": (11_000, 14_400),
                "ts4": (15_500, 19_200),
            },
        )
    )

    # 2. Structural Tags, Credits, Speaker Prefixes & Backing Vocal Parentheticals
    scenarios.append(
        BenchmarkScenario(
            name="annotations_and_metadata",
            duration_ms=36_000,
            lines=[
                {"id": "m_credit1", "text": "作词：繁星"},
                {"id": "m_credit2", "text": "作曲/编曲：晨星"},
                {"id": "m_intro", "text": "[Intro]"},
                {"id": "m_v1", "text": "男：霓虹在夜里切开一道缝"},
                {"id": "m_v2", "text": "[Chorus] 我们在回声里交换名字 (和声：交换名字)"},
                {"id": "m_break", "text": "[间奏 8Bar]"},
                {"id": "m_v3", "text": "女：按下回车，让这一刻落地（合）"},
                {"id": "m_v4", "text": "每个字都要踩准它的光 (x2)"},
            ],
            words=[
                TimedWord("霓虹在夜里", 6.0, 7.8, 0.92),
                TimedWord("切开一道缝", 7.8, 9.8, 0.90),
                TimedWord("我们在回声里", 11.0, 13.0, 0.93),
                TimedWord("交换名字", 13.0, 14.8, 0.91),
                TimedWord("按下回车", 23.0, 24.6, 0.89),
                TimedWord("让这一刻落地", 24.6, 27.2, 0.92),
                TimedWord("每个字都要", 28.0, 29.8, 0.90),
                TimedWord("踩准它的光", 29.8, 32.2, 0.91),
            ],
            expected={
                "m_credit1": None,
                "m_credit2": None,
                "m_intro": None,
                "m_v1": (6_000, 9_800),
                "m_v2": (11_000, 14_800),
                "m_break": None,
                "m_v3": (23_000, 27_200),
                "m_v4": (28_000, 32_200),
            },
        )
    )

    # 3. Mandarin Homophones & Nasal/Retroflex/Lateral Singing Confusions
    scenarios.append(
        BenchmarkScenario(
            name="mandarin_homophones_near_sounds",
            duration_ms=28_000,
            lines=[
                {"id": "h1", "text": "星河在脚下散开"},
                {"id": "h2", "text": "我把沉默调成蓝色的噪声"},
                {"id": "h3", "text": "是粒子也是观测者"},
                {"id": "h4", "text": "风吹过你的长发"},
            ],
            words=[
                TimedWord("心河再角下", 2.0, 4.0, 0.84),
                TimedWord("伞开", 4.0, 5.2, 0.82),
                TimedWord("我把沉没", 6.5, 8.2, 0.85),
                TimedWord("调成兰色的澡声", 8.2, 11.4, 0.83),
                TimedWord("思栗子", 13.0, 14.5, 0.81),
                TimedWord("也似官测者", 14.5, 16.8, 0.84),
                TimedWord("封催过", 18.2, 19.8, 0.82),
                TimedWord("礼的常发", 19.8, 22.0, 0.85),
            ],
            expected={
                "h1": (2_000, 5_200),
                "h2": (6_500, 11_400),
                "h3": (13_000, 16_800),
                "h4": (18_200, 22_000),
            },
        )
    )

    # 4. Swallowed Words, Breath Vocables & Merged Multi-Line CJK Whisper Tokens
    scenarios.append(
        BenchmarkScenario(
            name="swallowed_and_merged_tokens",
            duration_ms=26_000,
            lines=[
                {"id": "sw1", "text": "霓虹在夜里切开一道缝"},
                {"id": "sw2", "text": "我把沉默调成蓝色的噪声"},
                {"id": "sw3", "text": "下一拍时间会替我回答"},
                {"id": "sw4", "text": "直到最后一秒仍然滚动"},
            ],
            words=[
                # Breath prefix + two full lines merged into one sticky CJK token!
                TimedWord("啊霓虹在夜里切开一道缝我把沉默调成蓝色的噪声", 1.6, 10.4, 0.88),
                # Swallowed prefix ("下一拍") under drum fill; only second half survived
                TimedWord("时间会替我回答", 12.2, 15.0, 0.86),
                # Dropped particles/syllables inside fast phrase
                TimedWord("直到最后秒仍滚动", 16.5, 20.2, 0.84),
            ],
            expected={
                "sw1": (2_000, 5_800),
                "sw2": (5_800, 10_400),
                "sw3": (11_200, 15_000),
                "sw4": (16_500, 20_200),
            },
        )
    )

    # 5. Multilingual & Code-Switching (C-Pop Bilingual, JP Kanji<->Kana, KO Liaison, EN Contractions/Compounds)
    scenarios.append(
        BenchmarkScenario(
            name="multilingual_and_code_switching",
            duration_ms=42_000,
            lines=[
                {"id": "ml_en1", "text": "Falling through the starlight"},
                {"id": "ml_en2", "text": "I'm going to hold you until daylight"},
                {"id": "ml_mix1", "text": "说声 goodbye 在 7 秒之后"},
                {"id": "ml_ja1", "text": "夜空（よぞら）に星が光る"},
                {"id": "ml_ja2", "text": "夢の向こうへ走り出す"},
                {"id": "ml_ko1", "text": "별빛 아래 너와 나"},
                {"id": "ml_ko2", "text": "국물처럼 따뜻한 밤"},
            ],
            words=[
                TimedWord("Fallin'", 1.0, 1.8, 0.89),
                TimedWord("through", 1.8, 2.3, 0.92),
                TimedWord("star", 2.3, 2.8, 0.91),
                TimedWord("light", 2.8, 3.6, 0.90),
                TimedWord("Im", 4.5, 4.9, 0.86),
                TimedWord("gonna", 4.9, 5.5, 0.88),
                TimedWord("hold", 5.5, 6.0, 0.92),
                TimedWord("you", 6.0, 6.4, 0.90),
                TimedWord("'til", 6.4, 6.9, 0.85),
                TimedWord("daylight", 6.9, 8.0, 0.91),
                TimedWord("说声", 10.0, 10.8, 0.90),
                TimedWord("goodbye", 10.8, 11.7, 0.88),
                TimedWord("在七秒之后", 11.7, 13.8, 0.91),
                # Whisper outputs Hiragana instead of Kanji
                TimedWord("よぞらに", 16.0, 17.6, 0.90),
                TimedWord("ほしがひかる", 17.6, 19.8, 0.91),
                TimedWord("ゆめのむこうへ", 21.0, 23.0, 0.89),
                TimedWord("はしりだす", 23.0, 25.0, 0.90),
                # Whisper outputs Korean phonological liaison / nasalized spelling
                TimedWord("별비", 27.0, 28.0, 0.88),
                TimedWord("다래", 28.0, 29.0, 0.87),
                TimedWord("너와 나", 29.0, 30.6, 0.92),
                TimedWord("궁물처럼", 32.0, 33.8, 0.86),
                TimedWord("따뜨탄 밤", 33.8, 36.0, 0.85),
            ],
            expected={
                "ml_en1": (1_000, 3_600),
                "ml_en2": (4_500, 8_000),
                "ml_mix1": (10_000, 13_800),
                "ml_ja1": (16_000, 19_800),
                "ml_ja2": (21_000, 25_000),
                "ml_ko1": (27_000, 30_600),
                "ml_ko2": (32_000, 36_000),
            },
        )
    )

    # 6. Four Identical Choruses with Realistic Per-Word Whisper Tokens & Noisy Early Verses
    chorus_texts = [
        "我们在回声里交换名字",
        "抓紧我",
        "每个字都要踩准它的光",
        "别走",
    ]
    c_lines: list[dict] = [
        {"id": "v1_1", "text": "城市灯火慢慢熄灭"},
        {"id": "v1_2", "text": "留下通往黎明长街"},
    ]
    # Verse 1 has 2 homophones on 8-char lines (literal sim 6/8 = 0.75 < 0.82!)
    c_words: list[TimedWord] = [
        TimedWord("成市灯火漫漫熄灭", 8.0, 11.5, 0.85),
        TimedWord("流下通往黎明常街", 12.0, 15.5, 0.84),
    ]
    c_expected: dict[str, tuple[int, int] | None] = {
        "v1_1": (8_000, 11_500),
        "v1_2": (12_000, 15_500),
    }
    chorus_starts = [18.0, 58.0, 102.0, 142.0]
    chorus_probs = [0.81, 0.84, 0.97, 0.99]
    for c_idx, (base_t, prob) in enumerate(zip(chorus_starts, chorus_probs), start=1):
        for l_idx, text in enumerate(chorus_texts, start=1):
            lid = f"c{c_idx}_{l_idx}"
            s_t = base_t + (l_idx - 1) * 3.5
            e_t = s_t + 2.8
            c_lines.append({"id": lid, "text": text})
            # Early choruses have 2 homophones so naive literal matcher jumps Chorus 1 lyrics straight to Chorus 3!
            asr_text = (
                text.replace("回声", "回生").replace("名字", "明字").replace("踩准", "采准").replace("它的", "她的")
                if c_idx <= 2
                else text
            )
            step_dt = (e_t - s_t) / len(asr_text)
            for ch_i, ch in enumerate(asr_text):
                c_words.append(
                    TimedWord(ch, round(s_t + ch_i * step_dt, 3), round(s_t + (ch_i + 1) * step_dt, 3), prob)
                )
            c_expected[lid] = (round(s_t * 1000), round(e_t * 1000))

        if c_idx == 1:
            c_lines.append({"id": "v2_1", "text": "旧收音机里传来沙哑旋律"})
            c_lines.append({"id": "v2_2", "text": "把未说完的秘密藏进风里"})
            c_words.append(TimedWord("旧收音机里船来沙雅旋律", 38.0, 42.0, 0.78))
            c_words.append(TimedWord("把未说完的蜜密藏近风里", 43.0, 47.0, 0.77))
            c_expected["v2_1"] = (38_000, 42_000)
            c_expected["v2_2"] = (43_000, 47_000)
        elif c_idx == 2:
            c_lines.append({"id": "br_1", "text": "就算时间在此刻突然停摆"})
            c_words.append(TimedWord("就蒜时间再此刻突然停摆", 82.0, 86.5, 0.90))
            c_expected["br_1"] = (82_000, 86_500)

    scenarios.append(
        BenchmarkScenario(
            name="repeated_chorus_4x_disambiguation",
            duration_ms=165_000,
            lines=c_lines,
            words=c_words,
            expected=c_expected,
        )
    )

    # 7. Long Intro (28s), Long Instrumental Interlude (48s), Outro Hallucinations & Duration Clamp
    scenarios.append(
        BenchmarkScenario(
            name="long_intro_interlude_outro",
            duration_ms=145_000,
            lines=[
                {"id": "io1", "text": "穿过漫长黑夜的第一道光"},
                {"id": "io2", "text": "照亮沉睡在海底的旧船舱"},
                {"id": "io3", "text": "当潮水退去露出远方的岸"},
                {"id": "io4", "text": "我们终于抵达约定的彼岸"},
            ],
            words=[
                # Whisper intro hallucination on instrumental music
                TimedWord("字幕由粉丝压制", 2.5, 4.5, 0.62),
                TimedWord("穿过漫长黑夜的第一道光", 28.0, 32.5, 0.92),
                TimedWord("照亮沉睡在海底的旧船舱", 33.5, 38.0, 0.91),
                # 48-second guitar solo interlude (38.0s -> 86.0s) with one stray vocal hum
                TimedWord("嗯啊", 61.0, 62.0, 0.48),
                TimedWord("当潮水退去露出远方的岸", 86.0, 90.8, 0.93),
                # Last word end slightly exceeds duration_ms (145.12s > 145.00s) due to frame padding
                TimedWord("我们终于抵达约定的彼岸", 92.0, 145.12, 0.90),
            ],
            expected={
                "io1": (28_000, 32_500),
                "io2": (33_500, 38_000),
                "io3": (86_000, 90_800),
                "io4": (92_000, 101_000),  # Wait: note 145.12s - 92.0s = 53s > MAX_LINE_DURATION! Let's check realistic padded end!
            },
        )
    )
    # Fix io4 realistic audio duration so io4 is near end of song (141.0s .. 145.18s on 145_000ms track)
    scenarios[-1] = BenchmarkScenario(
        name="long_intro_interlude_outro",
        duration_ms=145_000,
        lines=scenarios[-1].lines,
        words=[
            TimedWord("字幕由粉丝压制", 2.5, 4.5, 0.62),
            TimedWord("穿过漫长黑夜的第一道光", 28.0, 32.5, 0.92),
            TimedWord("照亮沉睡在海底的旧船舱", 33.5, 38.0, 0.91),
            TimedWord("嗯啊", 61.0, 62.0, 0.48),
            TimedWord("当潮水退去露出远方的岸", 86.0, 90.8, 0.93),
            TimedWord("我们终于抵达约定的彼岸", 140.5, 145.18, 0.90),
        ],
        expected={
            "io1": (28_000, 32_500),
            "io2": (33_500, 38_000),
            "io3": (86_000, 90_800),
            "io4": (140_500, 145_000),
        },
    )

    # 8. Fast Dense Rap + Short 2-3 Char Hooks + Whisper Sticky Tokens & Overlap Jitter
    scenarios.append(
        BenchmarkScenario(
            name="fast_rap_and_short_hooks",
            duration_ms=18_000,
            lines=[
                {"id": "fr1", "text": "快节奏的鼓点敲碎夜的寂静"},
                {"id": "fr2", "text": "醒过来"},
                {"id": "fr3", "text": "每一秒呼吸都在和重力抗衡"},
                {"id": "fr4", "text": "自由"},
                {"id": "fr5", "text": "冲破这层透明却冰冷的屏障"},
                {"id": "fr6", "text": "醒过来"},
            ],
            words=[
                TimedWord("快节奏鼓点敲岁夜的寂静醒过来", 1.00, 2.95, 0.87),
                TimedWord("每一秒呼吸都在和重利抗横", 2.92, 4.30, 0.88),
                TimedWord("自由", 4.32, 4.85, 0.87),
                TimedWord("冲破这层透明却冰冷的屏帐", 4.85, 6.30, 0.90),
                TimedWord("醒过来", 6.32, 7.05, 0.88),
            ],
            expected={
                "fr1": (1_000, 2_550),
                "fr2": (2_550, 2_920),
                "fr3": (2_920, 4_300),
                "fr4": (4_320, 4_850),
                "fr5": (4_850, 6_300),
                "fr6": (6_320, 7_050),
            },
        )
    )

    # 9. Extra Unsung Verse in Lyrics + Omitted Audio Section Recovery
    scenarios.append(
        BenchmarkScenario(
            name="extra_unsung_and_missing_lyrics",
            duration_ms=55_000,
            lines=[
                {"id": "em1", "text": "第一段主歌在清晨悄然响起"},
                {"id": "em2", "text": "阳光洒满空无一人的站台"},
                # Extra unsung TV-cut lines in pasted lyrics (never sung in audio!)
                {"id": "em_unsung1", "text": "这段第二主歌在剪辑版里被删掉了"},
                {"id": "em_unsung2", "text": "根本没有任何人声唱出这一整句"},
                # Final chorus (meanwhile audio sang an unscripted ad-lib bridge before final chorus!)
                {"id": "em3", "text": "我们在终点重新拥抱彼此"},
                {"id": "em4", "text": "把所有遗憾留在昨天之外"},
            ],
            words=[
                TimedWord("第一段主歌在清晨悄然响起", 3.0, 6.8, 0.93),
                TimedWord("阳光洒满空无一人的站台", 7.2, 11.0, 0.92),
                # Audio has an unscripted bridge not written in lyrics!
                TimedWord("即兴哼唱的过渡段落不在歌词纸上", 18.0, 23.0, 0.88),
                TimedWord("我们在终点重新拥抱彼此", 30.0, 34.2, 0.94),
                TimedWord("把所有遗憾留在昨天之外", 34.8, 39.2, 0.93),
            ],
            expected={
                "em1": (3_000, 6_800),
                "em2": (7_200, 11_000),
                "em_unsung1": None,
                "em_unsung2": None,
                "em3": (30_000, 34_200),
                "em4": (34_800, 39_200),
            },
        )
    )

    # 10. Low-Quality Distorted ASR with Interior Garbled Line Backfill
    scenarios.append(
        BenchmarkScenario(
            name="low_quality_asr_stanza_backfill",
            duration_ms=32_000,
            lines=[
                {"id": "lq1", "text": "暴风雨把海面撕开一道裂口"},
                {"id": "lq2", "text": "灯塔在雾里闪烁微弱的信号"},
                {"id": "lq3", "text": "哪怕罗盘失灵也不曾退后"},
                {"id": "lq4", "text": "逆着狂风驶向黎明的港口"},
            ],
            words=[
                TimedWord("暴风雨把海面", 4.0, 5.8, 0.76),
                TimedWord("司开裂口", 5.8, 7.6, 0.72),
                # Line 2 severely distorted by cymbal crash into foreign gibberish tokens at exact singing window [8.2s..11.6s]
                TimedWord("噔嗒唔哩", 8.2, 9.8, 0.42),
                TimedWord("闪硕兴号", 9.8, 11.6, 0.45),
                # Line 3 completely garbled by distortion at [12.2s..15.4s]
                TimedWord("mumbled", 12.2, 15.4, 0.36),
                TimedWord("逆着狂风", 16.0, 17.8, 0.80),
                TimedWord("驶向黎明的港口", 17.8, 20.4, 0.84),
            ],
            expected={
                "lq1": (4_000, 7_600),
                "lq2": (8_200, 11_600),
                "lq3": (12_200, 15_400),
                "lq4": (16_000, 20_400),
            },
        )
    )

    return scenarios


def evaluate_engine(
    scenarios: list[BenchmarkScenario],
    runner,
    *,
    tolerance_ms: int = 800,
) -> dict[str, object]:
    total_sung_lines = 0
    matched_sung_lines = 0
    accurate_sung_lines = 0

    total_sung_units = 0
    accurate_sung_units = 0

    total_predictions = 0
    mismatched_predictions = 0  # Wrong occurrence (> 1200ms off) or unsung/metadata line falsely matched
    false_unsung_matches = 0
    monotonicity_violations = 0
    duration_overflows = 0

    start_errors_ms: list[int] = []
    end_errors_ms: list[int] = []
    all_pred_errors_ms: list[int] = []
    per_scenario: dict[str, dict[str, float]] = {}

    t0 = time.perf_counter()
    for sc in scenarios:
        preds = runner(sc.lines, sc.words, sc.duration_ms)
        pred_by_id = {str(item["id"]): item for item in preds}
        total_predictions += len(preds)

        # Check monotonicity & bounds (matching App.tsx isValidTimingRange & findTimingConflictIds)
        line_order = {str(line["id"]): idx for idx, line in enumerate(sc.lines)}
        valid_non_conflicting_ids: set[str] = set()
        prev_valid_end: int | None = None
        prev_valid_order = -1
        for item in preds:
            lid = str(item["id"])
            s_ms, e_ms = int(item["startMs"]), int(item["endMs"])
            cur_order = line_order.get(lid, -1)
            out_of_bounds = s_ms < 0 or e_ms <= s_ms or e_ms > sc.duration_ms
            if out_of_bounds:
                duration_overflows += 1
            if prev_valid_end is not None and (cur_order <= prev_valid_order or s_ms < prev_valid_end):
                monotonicity_violations += 1
                continue
            if not out_of_bounds:
                valid_non_conflicting_ids.add(lid)
                prev_valid_end = e_ms
                prev_valid_order = cur_order

        sc_sung = 0
        sc_acc = 0
        sc_mis = 0
        for line in sc.lines:
            lid = str(line["id"])
            truth = sc.expected[lid]
            pred = pred_by_id.get(lid) if lid in valid_non_conflicting_ids else None
            raw_pred = pred_by_id.get(lid)
            prep = preprocess_lyric_line(str(line["text"]))
            unit_cnt = max(1, len(encode_text_units(prep.core))) if not prep.is_metadata else 0

            if truth is None:
                if raw_pred is not None:
                    mismatched_predictions += 1
                    false_unsung_matches += 1
                    sc_mis += 1
                continue

            sc_sung += 1
            total_sung_lines += 1
            total_sung_units += unit_cnt
            true_s, true_e = truth
            if raw_pred is not None:
                all_pred_errors_ms.append(abs(int(raw_pred["startMs"]) - true_s))
                all_pred_errors_ms.append(abs(int(raw_pred["endMs"]) - true_e))
            if pred is None:
                if raw_pred is not None:
                    # Predicted out-of-bounds or overlapping conflict rejected by timeline
                    mismatched_predictions += 1
                    sc_mis += 1
                continue

            matched_sung_lines += 1
            p_s, p_e = int(pred["startMs"]), int(pred["endMs"])
            s_err = abs(p_s - true_s)
            e_err = abs(p_e - true_e)

            # Overlap / proximity check against true occurrence
            overlap = max(0, min(p_e, true_e) - max(p_s, true_s))
            true_dur = max(1, true_e - true_s)
            if s_err <= tolerance_ms and e_err <= tolerance_ms:
                accurate_sung_lines += 1
                accurate_sung_units += unit_cnt
                sc_acc += 1
                start_errors_ms.append(s_err)
                end_errors_ms.append(e_err)
            elif overlap / true_dur >= 0.55 and s_err <= 1_400 and e_err <= 1_400:
                # Partial boundary shift (e.g. swallowed prefix) - count proportional unit coverage
                accurate_sung_lines += 1
                cov = min(1.0, overlap / true_dur)
                accurate_sung_units += round(unit_cnt * cov)
                sc_acc += 1
                start_errors_ms.append(s_err)
                end_errors_ms.append(e_err)
            else:
                mismatched_predictions += 1
                sc_mis += 1

        per_scenario[sc.name] = {
            "lineRecall": round(sc_acc / max(1, sc_sung), 4),
            "mismatches": sc_mis,
        }

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    all_errors = sorted(start_errors_ms + end_errors_ms)
    mae_ms = round(sum(all_errors) / len(all_errors), 1) if all_errors else 0.0
    p95_ms = all_errors[min(len(all_errors) - 1, int(len(all_errors) * 0.95))] if all_errors else 0
    sorted_pred_errors = sorted(all_pred_errors_ms)
    overall_mae_ms = round(sum(sorted_pred_errors) / len(sorted_pred_errors), 1) if sorted_pred_errors else 0.0
    overall_p95_ms = (
        sorted_pred_errors[min(len(sorted_pred_errors) - 1, int(len(sorted_pred_errors) * 0.95))]
        if sorted_pred_errors
        else 0
    )

    return {
        "totalSungLines": total_sung_lines,
        "accurateSungLines": accurate_sung_lines,
        "lineMatchRate": round(accurate_sung_lines / max(1, total_sung_lines), 4),
        "wordUnitMatchRate": round(accurate_sung_units / max(1, total_sung_units), 4),
        "totalPredictions": total_predictions,
        "mismatchedPredictions": mismatched_predictions,
        "mismatchRate": round(mismatched_predictions / max(1, total_predictions), 4),
        "falseUnsungMatches": false_unsung_matches,
        "monotonicityViolations": monotonicity_violations,
        "durationOverflows": duration_overflows,
        "boundaryMaeMs": mae_ms,
        "boundaryP95Ms": p95_ms,
        "overallPredictedMaeMs": overall_mae_ms,
        "overallPredictedP95Ms": overall_p95_ms,
        "elapsedMs": round(elapsed_ms, 2),
        "perScenario": per_scenario,
    }


class AdversarialAlignmentTests(unittest.TestCase):
    def test_upgraded_engine_dramatically_outperforms_legacy_across_all_scenarios(self) -> None:
        scenarios = build_adversarial_scenarios()
        legacy_metrics = evaluate_engine(
            scenarios,
            lambda lines, words, _dur: legacy_find_trusted_anchors(lines, words),
        )
        upgraded_anchor_metrics = evaluate_engine(
            scenarios,
            lambda lines, words, dur: find_trusted_anchors(lines, words, duration_ms=dur),
        )
        upgraded_full_metrics = evaluate_engine(
            scenarios,
            lambda lines, words, dur: align_lyrics_with_words(lines, words, duration_ms=dur),
        )

        self.assertLess(legacy_metrics["lineMatchRate"], 0.40)
        self.assertGreater(legacy_metrics["mismatchRate"], 0.15)
        self.assertGreaterEqual(upgraded_anchor_metrics["lineMatchRate"], 0.96)
        self.assertEqual(upgraded_full_metrics["lineMatchRate"], 1.0)
        self.assertGreaterEqual(upgraded_full_metrics["wordUnitMatchRate"], 0.99)
        self.assertEqual(upgraded_full_metrics["mismatchedPredictions"], 0)
        self.assertEqual(upgraded_full_metrics["falseUnsungMatches"], 0)
        self.assertEqual(upgraded_full_metrics["monotonicityViolations"], 0)
        self.assertEqual(upgraded_full_metrics["durationOverflows"], 0)
        self.assertLessEqual(upgraded_full_metrics["boundaryMaeMs"], 120.0)

    def test_100_line_song_performance_stays_well_under_500ms(self) -> None:
        stanza_pool = [
            "霓虹在夜里切开一道裂缝",
            "我把沉默调成蓝色的噪声",
            "下一拍时间会替我来回答",
            "风吹过站台尽头的旧路灯",
            "城市的灯火在雨里慢慢熄灭",
            "留下一条通往黎明的长街",
            "旧收音机里传来沙哑旋律",
            "把未说完的秘密藏进风里",
            "就算时间在此刻突然停摆",
            "穿过漫长黑夜的第一道光",
            "照亮沉睡在海底的旧船舱",
            "当潮水退去露出远方的岸",
            "我们在回声里交换名字",
            "每个字都要踩准它的光",
            "冲破这层透明冰冷的屏障",
            "直到最后一秒仍然在滚动",
        ]
        lines = [
            {"id": f"line-{i}", "text": stanza_pool[i % len(stanza_pool)]}
            for i in range(100)
        ]
        words = [
            TimedWord(stanza_pool[i % len(stanza_pool)], i * 2.4, i * 2.4 + 2.0, 0.91)
            for i in range(100)
        ]
        align_lyrics_with_words(lines[:2], words[:2], duration_ms=10_000)
        t0 = time.perf_counter()
        aligned = align_lyrics_with_words(lines, words, duration_ms=250_000)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        self.assertEqual(len(aligned), 100)
        self.assertLess(elapsed_ms, 500.0)

    def test_sofa_skips_metadata_and_strips_annotations_before_tokenization(self) -> None:
        from shadowtick_ai.sofa import _build_alignment_ranges

        lines = [
            {"id": "meta1", "text": "作词：繁星"},
            {"id": "meta2", "text": "[Verse 1]"},
            {"id": "l1", "text": "男：星河（和声：星河）"},
            {"id": "l2", "text": "[Chorus] 未来 (x2)"},
        ]
        anchors = [{"id": "l2", "lineIndex": 3, "startMs": 12_000, "endMs": 14_000, "confidence": 0.9}]
        ranges, skipped = _build_alignment_ranges(
            lines,
            anchors,
            20_000,
            {"xing", "he", "wei", "lai"},
            language="zh",
        )
        self.assertEqual(skipped, 0)
        self.assertEqual(ranges[0].tokens_by_line, ((), (), ("xing", "he")))
        self.assertEqual(ranges[1].tokens_by_line, (("wei", "lai"),))

    def test_lyric_preprocessing_preserves_sung_echoes_and_filters_metadata(self) -> None:
        for meta in ("[ti:星河]", "[Verse 2]", "（间奏 16s）", "作词：繁星", "Composed by: Morningstar", "纯音乐，请欣赏"):
            self.assertTrue(preprocess_lyric_line(meta).is_metadata, meta)

        furigana = preprocess_lyric_line("夜空（よぞら）に星(ほし)が光る")
        self.assertFalse(furigana.is_metadata)
        self.assertEqual(furigana.core, "夜空に星が光る")

        echo = preprocess_lyric_line("[Chorus] 男：星河在脚下 (在脚下) (和声：啊) (x2)")
        self.assertFalse(echo.is_metadata)
        self.assertEqual(echo.core, "星河在脚下")
        self.assertEqual(echo.full, "星河在脚下 在脚下")

    def test_monotonic_sanitizer_resolves_overlaps_and_duration_bounds(self) -> None:
        from shadowtick_ai.matching import sanitize_monotonic_alignments

        lines = [{"id": "a", "text": "甲"}, {"id": "b", "text": "乙"}, {"id": "c", "text": "丙"}]
        dirty = [
            {"id": "a", "startMs": 1_000, "endMs": 2_500, "confidence": 0.9},
            {"id": "b", "startMs": 2_200, "endMs": 4_000, "confidence": 0.85},
            {"id": "c", "startMs": 3_950, "endMs": 5_400, "confidence": 0.88},
        ]
        cleaned = sanitize_monotonic_alignments(lines, dirty, duration_ms=5_000)
        self.assertEqual(
            [(item["id"], item["startMs"], item["endMs"]) for item in cleaned],
            [("a", 1_000, 2_200), ("b", 2_200, 3_950), ("c", 3_950, 5_000)],
        )

    def test_pipeline_align_request_routes_bilingual_lyrics_and_backfills(self) -> None:
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        from shadowtick_ai.pipeline import align_request

        with tempfile.TemporaryDirectory() as temp:
            media = Path(temp) / "song.wav"
            media.write_bytes(b"RIFF")
            lines = [
                {"id": "l1", "text": "星河在脚下散开"},
                {"id": "l2", "text": "Shadow on the skyline"},
                {"id": "l3", "text": "我们在回声里交换名字"},
            ]
            words = [
                TimedWord("星河在脚下散开", 2.0, 5.0, 0.94),
                TimedWord("Shadow on the skyline", 5.6, 8.8, 0.91),
                TimedWord("我们在回声里交换名字", 9.5, 13.4, 0.93),
            ]
            sofa_calls: list[str] = []

            def fake_sofa(vocal, req_lines, anchors, dur, work, ffmpeg, act_s, act_e, language="zh", *, words):
                self.assertEqual(len(words), len(lines))
                sofa_calls.append(language)
                return (
                    [
                        {
                            "id": str(a["id"]),
                            "startMs": int(a["startMs"]),
                            "endMs": int(a["endMs"]),
                            "confidence": float(a["confidence"]),
                        }
                        for a in anchors
                    ],
                    [],
                    True,
                )

            with patch("shadowtick_ai.pipeline.runtime_diagnostics", return_value={}), \
                 patch("shadowtick_ai.pipeline._resolve_ffmpeg", return_value="ffmpeg"), \
                 patch("shadowtick_ai.pipeline._resolve_separator_runtime", return_value=("cpu", "CPU")), \
                 patch("shadowtick_ai.pipeline._separate_vocals", return_value=(media, [], "Kim_Vocal_2.onnx")), \
                 patch("shadowtick_ai.pipeline._normalize_audio"), \
                 patch("shadowtick_ai.pipeline._transcribe_with_fallback", return_value=(words, "cpu-int8")), \
                 patch("shadowtick_ai.pipeline.refine_with_sofa", side_effect=fake_sofa):
                response = align_request(
                    {"requestId": "req-1", "mediaPath": str(media), "durationMs": 13_200.8, "lines": lines},
                    lambda _msg: None,
                )

            self.assertEqual(sofa_calls, ["zh"])
            self.assertEqual([item["id"] for item in response["aligned"]], ["l1", "l2", "l3"])
            self.assertEqual(response["aligned"][-1]["endMs"], 13_200)


if __name__ == "__main__":
    unittest.main()
