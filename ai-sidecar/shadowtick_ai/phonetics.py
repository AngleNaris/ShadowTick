"""Dual-layer text and phonetic normalization for multilingual lyric alignment."""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
import re
import sys
import unicodedata
import zipfile

from pykakasi import kakasi
from pypinyin import Style, lazy_pinyin

from .han_fold import fold_han_variants


@dataclass(frozen=True, slots=True)
class PreparedLyric:
    raw: str
    core: str
    full: str
    is_metadata: bool


@dataclass(frozen=True, slots=True)
class AlignmentUnit:
    kind: str       # "zh" | "ja" | "ko" | "en"
    surface: str    # Canonical surface token
    phonetic: str   # Canonical phonetic key
    initial: str    # Consonant onset / initial
    final: str      # Vowel nucleus + coda / rhyme
    stem: str       # Stemmed token (for English inflections)
    weight: float   # Alignment importance weight (0.55 for fillers, 1.0 for content)
    char_span: int  # Raw character span weight for sub-token timing interpolation


_JAPANESE_CONVERTER = kakasi()

# LRC tags, credits, and pure structural headers that must never consume sung audio
_LRC_META_RE = re.compile(
    r"^\s*\[(?:ti|ar|al|au|by|offset|length|re|ve|tool|id|la|total|kana|qq|sign)\s*:[^\]]*\]\s*$",
    re.IGNORECASE,
)
_SECTION_KEYWORDS = (
    r"intro|outro|verse|chorus|pre[\s\-]*chorus|post[\s\-]*chorus|bridge|hook|"
    r"interlude|solo|guitar\s+solo|piano\s+solo|instrumental|music|break|coda|ending|refrain|"
    r"主歌|副歌|预副歌|前奏|间奏|間奏|尾奏|桥段|橋段|过渡|過渡|独奏|獨奏|纯音乐|純音樂|伴奏"
)
_PURE_SECTION_RE = re.compile(
    rf"^\s*[\[\(【（《〈\-~～*]*\s*(?:{_SECTION_KEYWORDS})"
    r"(?:\s*[#0-9一二三四五六七八九十A-Za-z\-]+|\s*\d+\s*(?:bar|bars|s|sec|秒|小节|小節))?"
    r"\s*[\]\)】）》〉\-~～*]*\s*$",
    re.IGNORECASE,
)
_PURE_INSTRUMENTAL_NOTICE_RE = re.compile(
    r"^\s*(?:纯音乐[，,\s]*请欣赏|純音樂[，,\s]*請欣賞|instrumental|music\s*\.*)\s*$",
    re.IGNORECASE,
)
_CREDIT_ROLES = (
    r"作词|作詞|作曲|编曲|編曲|词曲|詞曲|制作人|製作人|制作|製作|混音|母带|母帶|录音|錄音|"
    r"监制|監製|统筹|統籌|出品|发行|發行|吉他|贝斯|貝斯|弦乐|弦樂|鼓|键盘|鍵盤|"
    r"和声编写|和聲編寫|和声|和聲|配唱制作人|配唱|文案|封面|视觉|視覺|OP|SP|"
    r"演唱|原唱|翻唱|词|詞|曲|编|編|唱|"
    r"lyrics?(?:\s+by)?|composed?(?:\s+by)?|arranged?(?:\s+by)?|produced?(?:\s+by)?|"
    r"mixed?(?:\s+by)?|mastered?(?:\s+by)?|vocals?(?:\s+by)?|feat\.?|ft\.?"
)
_CREDIT_LINE_RE = re.compile(
    rf"^\s*(?:{_CREDIT_ROLES})(?:\s*[/／、&＆|｜]\s*(?:{_CREDIT_ROLES}))*\s*[:：]\s*\S+.*$",
    re.IGNORECASE,
)

_INLINE_TAG_RE = re.compile(r"<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>|\{[^}]*\}")
_LEADING_SECTION_TAG_RE = re.compile(
    rf"^\s*(?:[\[\(【（]\s*(?:{_SECTION_KEYWORDS})(?:\s*[#0-9一二三四五六七八九十A-Za-z]+)?\s*[\]\)】）]\s*)+",
    re.IGNORECASE,
)
_SPEAKER_PREFIX_RE = re.compile(
    r"^\s*(?:[\[\(【（]\s*(?:男|女|合|合唱|男声|女声|男聲|女聲|独唱|獨唱)\s*[\]\)】）]\s*"
    r"|(?:男|女|合|合唱|男声|女声|男聲|女聲)\s*[:：]\s*)"
)
_TRAILING_REPEAT_RE = re.compile(
    r"\s*(?:[\[\(【（]?\s*(?:[x×*]\s*\d+|\d+\s*[x×]|repeat|重复|重複)\s*[\]\)】）]?\s*)+$",
    re.IGNORECASE,
)
_FURIGANA_RE = re.compile(
    r"(?<=[\u3400-\u9fff\uf900-\ufaff])(?:[\(（《〈【][ぁ-ゖァ-ヺー]+[\)）》〉】])"
)
_STAGE_NOTE_INNER_RE = re.compile(
    r"^\s*(?:和声|和聲|和音|伴唱|合|合唱|背景|伴奏|间奏|間奏|独白|獨白|旁白|口白|念白|"
    r"backing(?:\s+vocals?)?|harmony|ad[\s\-]*lib|whisper|spoken|os|echo|rap)"
    r"(?:$|[\s:：，,、].*)$",
    re.IGNORECASE,
)
_BRACKET_GROUP_RE = re.compile(r"([\(\[（【《〈])([^\(\)\[\]（【】）《》〈〉]{1,80})([\)\]）】》〉])")
_ORNAMENT_RE = re.compile(r"[♪♫♬♩♭♯〜～~—─_★☆✦✧·•]+")

_ZH_FILLERS = frozenset("的得地了着吗呢吧啊呀哦喔嗯啦哇唉噢哟呵")
_EN_FILLERS = frozenset({"a", "an", "the", "oh", "ah", "uh", "mm", "hmm", "ooh", "woah", "whoa", "yeah", "yah", "la", "na"})
_JA_FILLERS = frozenset({"あ", "ああ", "お", "おお", "ん", "ね", "よ", "な"})

_EN_CONTRACTIONS: dict[str, tuple[str, ...]] = {
    "gonna": ("going", "to"),
    "wanna": ("want", "to"),
    "gotta": ("got", "to"),
    "lemme": ("let", "me"),
    "gimme": ("give", "me"),
    "kinda": ("kind", "of"),
    "outta": ("out", "of"),
    "c'mon": ("come", "on"),
    "cmon": ("come", "on"),
    "'cause": ("because",),
    "cuz": ("because",),
    "coz": ("because",),
    "'til": ("until",),
    "im": ("i", "am"),
    "i'm": ("i", "am"),
    "you're": ("you", "are"),
    "youre": ("you", "are"),
    "we're": ("we", "are"),
    "they're": ("they", "are"),
}

_EN_DIGIT_WORDS = {
    "0": "zero", "1": "one", "2": "two", "3": "three", "4": "four",
    "5": "five", "6": "six", "7": "seven", "8": "eight", "9": "nine",
    "10": "ten",
}
_ZH_DIGIT_CHARS = "零一二三四五六七八九"


def _digits_to_zh(digits: str) -> str:
    if len(digits) == 2 and digits[0] != "0":
        tens = int(digits[0])
        ones = int(digits[1])
        prefix = "十" if tens == 1 else _ZH_DIGIT_CHARS[tens] + "十"
        return prefix + ("" if ones == 0 else _ZH_DIGIT_CHARS[ones])
    if digits == "100":
        return "一百"
    if digits == "1000":
        return "一千"
    return "".join(_ZH_DIGIT_CHARS[ord(ch) - 48] for ch in digits if "0" <= ch <= "9")


def preprocess_lyric_line(raw_text: str) -> PreparedLyric:
    """Clean structural annotations while keeping raw display lyrics untouched."""
    normalized = unicodedata.normalize("NFKC", raw_text or "")
    normalized = normalized.replace("’", "'").replace("‘", "'").replace("‛", "'")
    stripped = _INLINE_TAG_RE.sub(" ", normalized).strip()
    if not stripped:
        return PreparedLyric(raw_text, "", "", True)

    if (
        _LRC_META_RE.match(stripped)
        or _PURE_SECTION_RE.match(stripped)
        or _PURE_INSTRUMENTAL_NOTICE_RE.match(stripped)
        or _CREDIT_LINE_RE.match(stripped)
    ):
        return PreparedLyric(raw_text, "", "", True)

    cleaned = _LEADING_SECTION_TAG_RE.sub("", stripped)
    cleaned = _SPEAKER_PREFIX_RE.sub("", cleaned)
    cleaned = _TRAILING_REPEAT_RE.sub("", cleaned)
    cleaned = _FURIGANA_RE.sub("", cleaned)
    cleaned = _ORNAMENT_RE.sub(" ", cleaned).strip()

    if not cleaned or _PURE_SECTION_RE.match(cleaned) or _PURE_INSTRUMENTAL_NOTICE_RE.match(cleaned):
        return PreparedLyric(raw_text, "", "", True)

    core_parts: list[str] = []
    full_parts: list[str] = []
    cursor = 0
    for match in _BRACKET_GROUP_RE.finditer(cleaned):
        before = cleaned[cursor:match.start()]
        if before:
            core_parts.append(before)
            full_parts.append(before)
        inner = match.group(2).strip()
        cursor = match.end()
        if not inner:
            continue
        if (
            _STAGE_NOTE_INNER_RE.match(inner)
            or _PURE_SECTION_RE.match(inner)
            or re.fullmatch(r"[x×*]\s*\d+|\d+\s*[x×]|repeat", inner, re.IGNORECASE)
        ):
            continue
        # Keep non-stage parentheticals in full variant, omit from core variant
        full_parts.append(f" {inner} ")

    tail = cleaned[cursor:]
    if tail:
        core_parts.append(tail)
        full_parts.append(tail)

    core_text = " ".join("".join(core_parts).split())
    full_text = " ".join("".join(full_parts).split())
    if not core_text and full_text:
        core_text = full_text

    has_alnum = any(ch.isalnum() for ch in full_text or core_text)
    if not has_alnum:
        return PreparedLyric(raw_text, "", "", True)
    return PreparedLyric(raw_text, core_text, full_text or core_text, False)


# --- Mandarin Pinyin Decomposition & Articulatory Similarity ---

_ZH_INITIALS = (
    "zh", "ch", "sh",
    "b", "p", "m", "f",
    "d", "t", "n", "l",
    "g", "k", "h",
    "j", "q", "x",
    "r", "z", "c", "s",
)


@lru_cache(maxsize=4096)
def split_pinyin_syllable(syllable: str) -> tuple[str, str]:
    s = re.sub(r"[^a-züv]", "", syllable.lower().replace("ü", "v").replace("u:", "v"))
    if not s:
        return "", ""
    # Normalize zero-initial y / w forms to canonical medial+final
    if s.startswith("yu"):
        rest = s[2:]
        return "", ("v" if not rest else "ve" if rest == "e" else "van" if rest == "an" else "vn" if rest == "n" else "v" + rest)
    if s.startswith("yi"):
        rest = s[2:]
        return "", ("i" if not rest else "i" + rest)
    if s.startswith("y"):
        rest = s[1:]
        if rest == "ou":
            return "", "iou"
        if rest in {"a", "e", "ao", "an", "ang", "ong"}:
            return "", ("iong" if rest == "ong" else "i" + rest)
        return "", rest
    if s.startswith("wu"):
        rest = s[2:]
        return "", ("u" if not rest else "u" + rest)
    if s.startswith("w"):
        rest = s[1:]
        if rest == "ei":
            return "", "uei"
        if rest == "en":
            return "", "uen"
        if rest == "eng":
            return "", "ueng"
        return "", "u" + rest

    initial = ""
    final = s
    for candidate in _ZH_INITIALS:
        if s.startswith(candidate):
            initial = candidate
            final = s[len(candidate):]
            break

    if initial in {"j", "q", "x"} and final.startswith("u"):
        final = "v" + final[1:]
    if final == "iu":
        final = "iou"
    elif final == "ui":
        final = "uei"
    elif final == "un":
        final = "uen"
    elif initial in {"z", "c", "s", "zh", "ch", "sh", "r"} and final == "i":
        final = "ii"  # Apical vowel distinct from palatal high front 'i'
    return initial, final


_INITIAL_SIM_PAIRS: dict[tuple[str, str], float] = {}


def _register_pairs(table: dict[tuple[str, str], float], pairs: list[tuple[str, str, float]]) -> None:
    for a, b, score in pairs:
        table[(a, b)] = score
        table[(b, a)] = score


_register_pairs(
    _INITIAL_SIM_PAIRS,
    [
        ("z", "zh", 0.90), ("c", "ch", 0.90), ("s", "sh", 0.90),
        ("n", "l", 0.84), ("r", "l", 0.74), ("f", "h", 0.78),
        ("b", "p", 0.68), ("d", "t", 0.68), ("g", "k", 0.68),
        ("j", "q", 0.68), ("z", "c", 0.66), ("zh", "ch", 0.66),
        ("j", "z", 0.62), ("j", "zh", 0.62), ("q", "c", 0.62), ("q", "ch", 0.62),
        ("x", "s", 0.68), ("x", "sh", 0.68),
        ("m", "n", 0.65), ("", "h", 0.55), ("", "n", 0.52),
    ],
)

_FINAL_SIM_PAIRS: dict[tuple[str, str], float] = {}
_register_pairs(
    _FINAL_SIM_PAIRS,
    [
        # Front vs back nasal confusion (ubiquitous in singing)
        ("an", "ang", 0.88), ("en", "eng", 0.88), ("in", "ing", 0.90),
        ("ian", "iang", 0.88), ("uan", "uang", 0.88),
        ("uen", "ueng", 0.86), ("uen", "ong", 0.82), ("eng", "ong", 0.80),
        ("ing", "iong", 0.78), ("van", "uan", 0.78), ("vn", "in", 0.82), ("vn", "uen", 0.78),
        # Open / sustained vowel shifts in singing
        ("o", "uo", 0.90), ("e", "o", 0.74), ("e", "uo", 0.72),
        ("ai", "ei", 0.72), ("ei", "uei", 0.76), ("ao", "iao", 0.72),
        ("ou", "iou", 0.76), ("ie", "ve", 0.80), ("i", "v", 0.78),
        ("a", "ia", 0.72), ("a", "ua", 0.72),
        ("an", "ian", 0.70), ("an", "uan", 0.70),
        ("en", "in", 0.74), ("eng", "ing", 0.74),
    ],
)


@lru_cache(maxsize=16384)
def mandarin_syllable_similarity(init_a: str, fin_a: str, init_b: str, fin_b: str) -> float:
    if init_a == init_b and fin_a == fin_b:
        return 1.0
    init_sim = 1.0 if init_a == init_b else _INITIAL_SIM_PAIRS.get((init_a, init_b), 0.0)
    fin_sim = 1.0 if fin_a == fin_b else _FINAL_SIM_PAIRS.get((fin_a, fin_b), 0.0)
    if fin_sim < 0.5:
        return 0.0
    # Singing sustains the vowel/rhyme for the majority of each note
    return 0.34 * init_sim + 0.66 * fin_sim


# --- Japanese Kana / Mora Normalization ---

def _katakana_to_hiragana(text: str) -> str:
    chars: list[str] = []
    for ch in text:
        code = ord(ch)
        if 0x30A1 <= code <= 0x30F6:
            chars.append(chr(code - 0x60))
        else:
            chars.append(ch)
    return "".join(chars)


_SMALL_KANA = frozenset("ゃゅょぁぃぅぇぉゎ")
_KANA_VOWEL_EXT = {
    "あ": "あ", "か": "あ", "が": "あ", "さ": "あ", "ざ": "あ", "た": "あ", "だ": "あ", "な": "あ", "は": "あ", "ば": "あ", "ぱ": "あ", "ま": "あ", "や": "あ", "ら": "あ", "わ": "あ", "ゃ": "あ",
    "い": "い", "き": "い", "ぎ": "い", "し": "い", "じ": "い", "ち": "い", "ぢ": "い", "に": "い", "ひ": "い", "び": "い", "ぴ": "い", "み": "い", "り": "い", "ぃ": "い",
    "う": "う", "く": "う", "ぐ": "う", "す": "う", "ず": "う", "つ": "う", "づ": "う", "ぬ": "う", "ふ": "う", "ぶ": "う", "ぷ": "う", "む": "う", "ゆ": "う", "る": "う", "ゅ": "う", "ゔ": "う",
    "え": "え", "け": "え", "げ": "え", "せ": "え", "ぜ": "え", "て": "え", "で": "え", "ね": "え", "へ": "え", "べ": "え", "ぺ": "え", "め": "え", "れ": "え", "ぇ": "え",
    "お": "う", "こ": "う", "ご": "う", "そ": "う", "ぞ": "う", "と": "う", "ど": "う", "の": "う", "ほ": "う", "ぼ": "う", "ぽ": "う", "も": "う", "よ": "う", "ろ": "う", "を": "う", "ょ": "う",
}

_KANA_ROMAJI_MAP = {
    "あ": ("", "a"), "い": ("", "i"), "う": ("", "u"), "え": ("", "e"), "お": ("", "o"), "を": ("", "o"),
    "か": ("k", "a"), "き": ("k", "i"), "く": ("k", "u"), "け": ("k", "e"), "こ": ("k", "o"),
    "が": ("g", "a"), "ぎ": ("g", "i"), "ぐ": ("g", "u"), "げ": ("g", "e"), "ご": ("g", "o"),
    "さ": ("s", "a"), "し": ("sh", "i"), "す": ("s", "u"), "せ": ("s", "e"), "そ": ("s", "o"),
    "ざ": ("z", "a"), "じ": ("j", "i"), "ず": ("z", "u"), "ぜ": ("z", "e"), "ぞ": ("z", "o"),
    "た": ("t", "a"), "ち": ("ch", "i"), "つ": ("ts", "u"), "て": ("t", "e"), "と": ("t", "o"),
    "だ": ("d", "a"), "ぢ": ("j", "i"), "づ": ("z", "u"), "で": ("d", "e"), "ど": ("d", "o"),
    "な": ("n", "a"), "に": ("n", "i"), "ぬ": ("n", "u"), "ね": ("n", "e"), "の": ("n", "o"),
    "は": ("h", "a"), "ひ": ("h", "i"), "ふ": ("f", "u"), "へ": ("h", "e"), "ほ": ("h", "o"),
    "ば": ("b", "a"), "び": ("b", "i"), "ぶ": ("b", "u"), "べ": ("b", "e"), "ぼ": ("b", "o"),
    "ぱ": ("p", "a"), "ぴ": ("p", "i"), "ぷ": ("p", "u"), "ぺ": ("p", "e"), "ぽ": ("p", "o"),
    "ま": ("m", "a"), "み": ("m", "i"), "む": ("m", "u"), "め": ("m", "e"), "も": ("m", "o"),
    "や": ("y", "a"), "ゆ": ("y", "u"), "よ": ("y", "o"),
    "ら": ("r", "a"), "り": ("r", "i"), "る": ("r", "u"), "れ": ("r", "e"), "ろ": ("r", "o"),
    "わ": ("w", "a"), "ん": ("", "N"), "っ": ("", "Q"), "ゔ": ("v", "u"),
    "きゃ": ("ky", "a"), "きゅ": ("ky", "u"), "きょ": ("ky", "o"),
    "ぎゃ": ("gy", "a"), "ぎゅ": ("gy", "u"), "ぎょ": ("gy", "o"),
    "しゃ": ("sh", "a"), "しゅ": ("sh", "u"), "しょ": ("sh", "o"),
    "じゃ": ("j", "a"), "じゅ": ("j", "u"), "じょ": ("j", "o"),
    "ちゃ": ("ch", "a"), "ちゅ": ("ch", "u"), "ちょ": ("ch", "o"),
    "にゃ": ("ny", "a"), "にゅ": ("ny", "u"), "にょ": ("ny", "o"),
    "ひゃ": ("hy", "a"), "ひゅ": ("hy", "u"), "ひょ": ("hy", "o"),
    "びゃ": ("by", "a"), "びゅ": ("by", "u"), "びょ": ("by", "o"),
    "ぴゃ": ("py", "a"), "ぴゅ": ("py", "u"), "ぴょ": ("py", "o"),
    "みゃ": ("my", "a"), "みゅ": ("my", "u"), "みょ": ("my", "o"),
    "りゃ": ("ry", "a"), "りゅ": ("ry", "u"), "りょ": ("ry", "o"),
    "ふぁ": ("f", "a"), "ふぃ": ("f", "i"), "ふぇ": ("f", "e"), "ふぉ": ("f", "o"),
    "てぃ": ("t", "i"), "でぃ": ("d", "i"), "うぃ": ("w", "i"), "うぇ": ("w", "e"), "うぉ": ("w", "o"),
}


def _split_hiragana_morae(hira: str) -> list[str]:
    hira = _katakana_to_hiragana(hira)
    expanded: list[str] = []
    for ch in hira:
        if ch == "ー":
            if expanded:
                ext = _KANA_VOWEL_EXT.get(expanded[-1][-1], "")
                if ext:
                    expanded.append(ext)
            continue
        if not ("\u3041" <= ch <= "\u3096"):
            continue
        if ch in _SMALL_KANA and expanded and expanded[-1] not in {"っ", "ん"}:
            expanded[-1] = expanded[-1] + ch
        else:
            expanded.append(ch)
    return expanded


_JA_VOICING_PAIRS = {
    ("k", "g"), ("g", "k"),
    ("s", "z"), ("z", "s"), ("sh", "j"), ("j", "sh"),
    ("t", "d"), ("d", "t"), ("ch", "j"), ("ts", "z"),
    ("h", "b"), ("b", "h"), ("h", "p"), ("p", "h"), ("b", "p"), ("p", "b"),
    ("h", "w"), ("w", "h"),  # Particle は read as wa
}


def japanese_mora_similarity(init_a: str, fin_a: str, init_b: str, fin_b: str) -> float:
    if init_a == init_b and fin_a == fin_b:
        return 1.0
    if fin_a != fin_b:
        # Japanese long vowel o/u alternation (おう vs おお)
        if not (init_a == "" and init_b == "" and {fin_a, fin_b} == {"o", "u"}):
            return 0.0
        return 0.88
    if (init_a, init_b) in _JA_VOICING_PAIRS:
        return 0.84
    return 0.55 if init_a == "" or init_b == "" else 0.0


# --- Korean Hangul Liaison & Phonological Normalization ---

_KO_ONSETS = ("g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h")
_KO_VOWELS = ("a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i")
# 28 finals mapped to (representative_coda, liaison_onset)
_KO_CODAS: tuple[tuple[str, str], ...] = (
    ("", ""), ("K", "g"), ("K", "kk"), ("K", "s"), ("N", "n"), ("N", "j"), ("N", "h"),
    ("T", "d"), ("L", "r"), ("L", "g"), ("L", "m"), ("L", "b"), ("L", "s"), ("L", "t"),
    ("L", "p"), ("L", "h"), ("M", "m"), ("P", "b"), ("P", "s"), ("T", "s"), ("T", "ss"),
    ("NG", ""), ("T", "j"), ("T", "ch"), ("K", "k"), ("T", "t"), ("P", "p"), ("T", ""),
)


def _encode_korean_span(span: str) -> list[AlignmentUnit]:
    chars = [ch for ch in span if 0xAC00 <= ord(ch) <= 0xD7A3]
    if not chars:
        return []
    raw_syllables: list[list[str]] = []
    liaison_onsets: list[str] = []
    for ch in chars:
        idx = ord(ch) - 0xAC00
        onset = _KO_ONSETS[idx // 588]
        vowel = _KO_VOWELS[(idx % 588) // 28]
        coda, liaison = _KO_CODAS[idx % 28]
        raw_syllables.append([onset, vowel, coda])
        liaison_onsets.append(liaison)

    # Apply liaison & nasalization across adjacent syllables in phrase
    for i in range(len(raw_syllables) - 1):
        coda = raw_syllables[i][2]
        next_onset = raw_syllables[i + 1][0]
        liaison = liaison_onsets[i]
        if coda and coda != "NG" and next_onset == "" and liaison:
            raw_syllables[i + 1][0] = liaison
            raw_syllables[i][2] = "" if coda != "L" or liaison == "r" else "L"
        elif coda in {"K", "T", "P"} and next_onset in {"n", "m"}:
            raw_syllables[i][2] = {"K": "NG", "T": "N", "P": "M"}[coda]

    units: list[AlignmentUnit] = []
    for ch, (onset, vowel, coda) in zip(chars, raw_syllables):
        rhyme = f"{vowel}_{coda}" if coda else vowel
        units.append(
            AlignmentUnit(
                kind="ko",
                surface=ch,
                phonetic=f"{onset}:{rhyme}",
                initial=onset,
                final=rhyme,
                stem=ch,
                weight=1.0,
                char_span=1,
            )
        )
    return units


_KO_ONSET_GROUPS = (
    frozenset({"g", "kk", "k"}),
    frozenset({"d", "tt", "t"}),
    frozenset({"b", "pp", "p"}),
    frozenset({"s", "ss"}),
    frozenset({"j", "jj", "ch"}),
    frozenset({"n", "r"}),
)
_KO_VOWEL_GROUPS = (
    frozenset({"ae", "e"}),
    frozenset({"yae", "ye"}),
    frozenset({"oe", "we", "wae"}),
    frozenset({"eo", "o"}),
    frozenset({"eu", "u"}),
)


def korean_syllable_similarity(init_a: str, fin_a: str, init_b: str, fin_b: str) -> float:
    if init_a == init_b and fin_a == fin_b:
        return 1.0
    vow_a, _, cod_a = fin_a.partition("_")
    vow_b, _, cod_b = fin_b.partition("_")
    vow_sim = 1.0 if vow_a == vow_b else (0.86 if any(vow_a in g and vow_b in g for g in _KO_VOWEL_GROUPS) else 0.0)
    if vow_sim == 0.0:
        return 0.0
    init_sim = 1.0 if init_a == init_b else (0.82 if any(init_a in g and init_b in g for g in _KO_ONSET_GROUPS) else 0.0)
    cod_sim = 1.0 if cod_a == cod_b else (0.75 if {cod_a, cod_b} <= {"N", "NG", "M"} or "" in {cod_a, cod_b} else 0.2)
    return 0.34 * init_sim + 0.46 * vow_sim + 0.20 * cod_sim


# --- Offline English Phonetics (Fast Zip CMUdict + Deterministic Fallback) ---

@lru_cache(maxsize=1)
def _load_cmudict() -> dict[str, str]:
    roots = [
        Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent.parent)) / "nltk_data" / "corpora" / "cmudict.zip",
    ]
    for candidate in roots:
        if not candidate.is_file():
            continue
        try:
            entries: dict[str, str] = {}
            with zipfile.ZipFile(candidate) as archive:
                member = next((n for n in archive.namelist() if n.endswith("cmudict")), None)
                if not member:
                    continue
                raw = archive.read(member).decode("utf-8", errors="ignore")
            for line in raw.splitlines():
                if not line or line.startswith(";;;"):
                    continue
                parts = line.split()
                if len(parts) < 2:
                    continue
                word = re.sub(r"\(\d+\)$", "", parts[0].lower())
                if word not in entries:
                    phones = [re.sub(r"[012]$", "", p).lower() for p in parts[1:]]
                    entries[word] = "_".join(phones)
            return entries
        except Exception:
            continue
    return {}


_ARPABET_TO_COMPACT = {
    "aa": "a", "ae": "a", "ah": "a", "ao": "o", "aw": "au", "ay": "ai",
    "eh": "e", "er": "er", "ey": "ei", "ih": "i", "iy": "i",
    "ow": "o", "oy": "oi", "uh": "u", "uw": "u",
    "b": "b", "ch": "ch", "d": "d", "dh": "d", "f": "f", "g": "g",
    "hh": "h", "jh": "j", "k": "k", "l": "l", "m": "m", "n": "n",
    "ng": "ng", "p": "p", "r": "r", "s": "s", "sh": "sh", "t": "t",
    "th": "s", "v": "v", "w": "w", "y": "y", "z": "z", "zh": "sh",
}


def _rule_english_phonetic(word: str) -> str:
    w = word.lower().replace("'", "")
    if not w:
        return ""
    w = re.sub(r"^kn", "n", w)
    w = re.sub(r"^wr", "r", w)
    w = re.sub(r"^wh", "w", w)
    w = re.sub(r"igh", "ai", w)
    w = re.sub(r"tion$", "shun", w)
    w = re.sub(r"sion$", "shun", w)
    w = re.sub(r"ph", "f", w)
    w = re.sub(r"ck", "k", w)
    w = re.sub(r"dg", "j", w)
    w = re.sub(r"tch", "ch", w)
    w = re.sub(r"sh", "S", w)
    w = re.sub(r"ch", "C", w)
    w = re.sub(r"th", "d", w)
    w = re.sub(r"ng", "N", w)
    w = re.sub(r"ee|ea", "i", w)
    w = re.sub(r"oo", "u", w)
    w = re.sub(r"ou|ow", "au", w)
    w = re.sub(r"ai|ay", "ei", w)
    w = re.sub(r"c(?=[eiy])", "s", w)
    w = w.replace("c", "k").replace("q", "k").replace("x", "ks")
    if len(w) > 3 and w.endswith("e") and w[-2] not in "aeiou":
        w = w[:-1]
    # Collapse adjacent duplicate letters
    collapsed = [w[0]]
    for ch in w[1:]:
        if ch != collapsed[-1]:
            collapsed.append(ch)
    return "".join(collapsed).replace("S", "sh").replace("C", "ch").replace("N", "ng")


@lru_cache(maxsize=8192)
def english_word_profile(word: str) -> tuple[str, str, str]:
    """Return (clean_surface, stem, compact_phonetic) for an English word."""
    w = word.lower().strip("'")
    if len(w) > 3 and (word.lower().endswith("in'") or w in {"fallin", "runnin", "walkin", "talkin", "singin", "dancin", "lovin", "cryin", "tryin", "flyin", "dyin", "livin", "givin", "comin", "goin"}):
        if w.endswith("in"):
            w = w + "g"
    clean = w.replace("'", "")
    stem = clean
    if len(stem) > 4 and stem.endswith("ing"):
        stem = stem[:-3]
    elif len(stem) > 4 and stem.endswith("ed"):
        stem = stem[:-2]
    elif len(stem) > 3 and stem.endswith("es"):
        stem = stem[:-2]
    elif len(stem) > 3 and stem.endswith("s") and not stem.endswith("ss"):
        stem = stem[:-1]

    cmu = _load_cmudict()
    arpabet = cmu.get(w) or cmu.get(clean)
    if arpabet:
        compact = "".join(_ARPABET_TO_COMPACT.get(p, p) for p in arpabet.split("_"))
    else:
        compact = _rule_english_phonetic(clean)
    return clean, stem, compact


def _short_levenshtein_sim(a: str, b: str) -> float:
    if a == b:
        return 1.0
    la, lb = len(a), len(b)
    if not la or not lb:
        return 0.0
    if abs(la - lb) > max(la, lb) // 2 + 1:
        return 0.0
    prev = list(range(lb + 1))
    for i, ca in enumerate(a, 1):
        curr = [i]
        for j, cb in enumerate(b, 1):
            curr.append(min(curr[-1] + 1, prev[j] + 1, prev[j - 1] + (ca != cb)))
        prev = curr
    return 1.0 - prev[-1] / max(la, lb)


# --- Unified Multilingual Text -> AlignmentUnit Sequence ---

_TOKEN_CHUNK_RE = re.compile(
    r"[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff]+"
    r"|[\uac00-\ud7a3]+(?:[ \t]+[\uac00-\ud7a3]+)*"
    r"|[A-Za-z]+(?:'[A-Za-z]+)*'?"
    r"|\d+"
)


def detect_dominant_script(texts: list[str]) -> str | None:
    han = kana = hangul = latin_words = 0
    for text in texts:
        if not text:
            continue
        for ch in text:
            if "\u3040" <= ch <= "\u30ff" or "\u31f0" <= ch <= "\u31ff":
                kana += 1
            elif "\u3400" <= ch <= "\u9fff" or "\uf900" <= ch <= "\ufaff":
                han += 1
            elif "\uac00" <= ch <= "\ud7a3":
                hangul += 1
        latin_words += len(re.findall(r"[A-Za-z]+(?:'[A-Za-z]+)*", text))

    if kana > 0 and (kana + han) >= max(hangul, latin_words):
        return "ja"
    counts = {"zh": han, "ko": hangul, "en": latin_words, "ja": kana}
    best_lang, best_val = max(counts.items(), key=lambda kv: kv[1])
    return best_lang if best_val > 0 else None


def encode_text_units(text: str, language_hint: str | None = None) -> tuple[AlignmentUnit, ...]:
    """Encode multilingual text into atomic alignment units with dual surface & phonetic features."""
    if not text:
        return ()
    norm = unicodedata.normalize("NFKC", text).replace("’", "'").replace("‘", "'")
    has_kana = any("\u3040" <= ch <= "\u30ff" or "\u31f0" <= ch <= "\u31ff" for ch in norm)
    treat_cjk_as_ja = has_kana or language_hint == "ja"

    units: list[AlignmentUnit] = []
    for match in _TOKEN_CHUNK_RE.finditer(norm):
        chunk = match.group(0)
        first = chunk[0]

        # 1. Korean Hangul
        if "\uac00" <= first <= "\ud7a3":
            units.extend(_encode_korean_span(chunk))
            continue

        # 2. Digits
        if first.isdigit():
            if language_hint == "en":
                words = [_EN_DIGIT_WORDS[chunk]] if chunk in _EN_DIGIT_WORDS else [_EN_DIGIT_WORDS.get(ch, ch) for ch in chunk]
                for w in words:
                    clean, stem, phon = english_word_profile(w)
                    units.append(AlignmentUnit("en", clean, phon, phon[:1], phon[1:], stem, 1.0, max(1, len(chunk) // len(words))))
            else:
                zh_num = _digits_to_zh(chunk)
                syllables = lazy_pinyin(zh_num, style=Style.NORMAL)
                for ch, syl in zip(zh_num, syllables):
                    init, fin = split_pinyin_syllable(syl)
                    units.append(AlignmentUnit("zh", ch, f"{init}:{fin}", init, fin, ch, 1.0, 1))
            continue

        # 3. English / Latin
        if first.isascii() and first.isalpha():
            lowered = chunk.lower()
            expanded = _EN_CONTRACTIONS.get(lowered) or _EN_CONTRACTIONS.get(lowered.strip("'"))
            words = list(expanded) if expanded else [lowered]
            span_share = max(1, len(chunk) // len(words))
            for w in words:
                clean, stem, phon = english_word_profile(w)
                if not clean:
                    continue
                weight = 0.55 if clean in _EN_FILLERS else 1.0
                units.append(
                    AlignmentUnit(
                        kind="en",
                        surface=clean,
                        phonetic=phon,
                        initial=phon[:1],
                        final=phon[1:],
                        stem=stem,
                        weight=weight,
                        char_span=span_share,
                    )
                )
            continue

        # 4. Japanese (Kana or CJK in Japanese context)
        if treat_cjk_as_ja:
            pieces = _JAPANESE_CONVERTER.convert(chunk)
            for piece in pieces:
                orig = piece.get("orig", "")
                hira = piece.get("hira", "") or _katakana_to_hiragana(orig)
                morae = _split_hiragana_morae(hira)
                if not morae:
                    continue
                folded_orig = fold_han_variants(_katakana_to_hiragana(orig))
                per_mora_surfaces = (
                    list(folded_orig)
                    if len(folded_orig) == len(morae)
                    else list(morae)
                )
                for surf, mora in zip(per_mora_surfaces, morae):
                    init, fin = _KANA_ROMAJI_MAP.get(mora, ("", mora))
                    weight = 0.60 if mora in _JA_FILLERS else 1.0
                    units.append(
                        AlignmentUnit(
                            kind="ja",
                            surface=surf,
                            phonetic=f"{init}{fin}",
                            initial=init,
                            final=fin,
                            stem=mora,
                            weight=weight,
                            char_span=1,
                        )
                    )
            continue

        # 5. Mandarin Chinese (preserve Traditional context for pypinyin before folding surface)
        syllables = lazy_pinyin(chunk, style=Style.NORMAL, errors=lambda s: list(s))
        folded = fold_han_variants(chunk)
        if len(syllables) != len(folded):
            syllables = [lazy_pinyin(ch, style=Style.NORMAL)[0] for ch in folded]
        for ch, syl in zip(folded, syllables):
            init, fin = split_pinyin_syllable(syl)
            weight = 0.58 if ch in _ZH_FILLERS else 1.0
            units.append(
                AlignmentUnit(
                    kind="zh",
                    surface=ch,
                    phonetic=f"{init}:{fin}",
                    initial=init,
                    final=fin,
                    stem=ch,
                    weight=weight,
                    char_span=1,
                )
            )
    return tuple(units)


def unit_similarity(left: AlignmentUnit, right: AlignmentUnit) -> tuple[float, float]:
    """Return (combined_similarity, surface_similarity) in [0.0, 1.0]."""
    if left.kind != right.kind:
        # Cross-script Japanese/Chinese single-kanji fallback when surface folds identically
        if {left.kind, right.kind} == {"zh", "ja"} and left.surface == right.surface:
            return 1.0, 1.0
        return 0.0, 0.0

    kind = left.kind
    if kind == "zh":
        if left.surface == right.surface:
            return 1.0, 1.0
        phone_sim = mandarin_syllable_similarity(left.initial, left.final, right.initial, right.final)
        if phone_sim >= 0.999:
            return 0.86, 0.0
        if phone_sim >= 0.78:
            return round(0.84 * phone_sim, 4), 0.0
        return 0.0, 0.0

    if kind == "ja":
        if left.surface == right.surface and left.stem == right.stem:
            return 1.0, 1.0
        # Kanji vs Hiragana/Katakana reading of the exact same mora
        if left.stem == right.stem or left.phonetic == right.phonetic:
            return 0.96, (1.0 if left.surface == right.surface else 0.75)
        mora_sim = japanese_mora_similarity(left.initial, left.final, right.initial, right.final)
        if mora_sim >= 0.80:
            return round(0.86 * mora_sim, 4), 0.0
        return 0.0, 0.0

    if kind == "ko":
        if left.surface == right.surface:
            return 1.0, 1.0
        ko_sim = korean_syllable_similarity(left.initial, left.final, right.initial, right.final)
        if ko_sim >= 0.98:
            return 0.94, 0.0
        if ko_sim >= 0.78:
            return round(0.86 * ko_sim, 4), 0.0
        return 0.0, 0.0

    # English
    if left.surface == right.surface:
        return 1.0, 1.0
    if left.stem == right.stem and len(left.stem) >= 3:
        return 0.93, 0.85
    if {left.surface, right.surface} == {"cause", "because"}:
        return 0.92, 0.75
    if left.phonetic and left.phonetic == right.phonetic:
        surf_sim = _short_levenshtein_sim(left.surface, right.surface)
        return 0.88 + 0.08 * surf_sim, surf_sim
    surf_sim = _short_levenshtein_sim(left.surface, right.surface)
    phone_sim = _short_levenshtein_sim(left.phonetic, right.phonetic) if left.phonetic and right.phonetic else 0.0
    best = max(surf_sim, 0.92 * phone_sim)
    if best >= 0.72:
        return round(best, 4), round(surf_sim, 4)
    return 0.0, 0.0
