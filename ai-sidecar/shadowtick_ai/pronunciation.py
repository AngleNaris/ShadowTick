"""Offline pronunciation fallback; never change source lyrics or invent timing."""
from functools import lru_cache
from pathlib import Path
import re
import sys


def _offline_data():
    import nltk
    root = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent.parent)) / "nltk_data"
    if str(root) not in nltk.data.path:
        nltk.data.path.insert(0, str(root))
    for resource in ("corpora/cmudict.zip", "taggers/averaged_perceptron_tagger.zip"):
        if not (root / resource).is_file():
            raise RuntimeError("离线发音资源缺失，请修复 AI 运行环境")


@lru_cache(maxsize=1)
def _english():
    _offline_data()
    from g2p_en import G2p
    return G2p()


@lru_cache(maxsize=2048)
def english_phones(word):
    engine = _english()
    phones = engine.cmu.get(word, [None])[0] or engine.predict(word)
    return tuple(re.sub(r"[012]$", "", p).lower() for p in phones)


def extend_english_dictionary(dictionary, texts, work, config=None):
    entries = {}
    for line in dictionary.read_text(encoding="utf-8").splitlines():
        word, separator, phones = line.partition("\t")
        if separator:
            entries[word] = phones
    unknown = set(re.findall(r"[a-z]+(?:['’][a-z]+)*", " ".join(texts).lower().replace("’", "'"))) - entries.keys()
    if not unknown:
        return dictionary, set(entries)
    import yaml
    vocabulary = yaml.safe_load((config or dictionary.with_name("config.yaml")).read_text(encoding="utf-8"))["vocab"]
    for word in sorted(unknown):
        phones = english_phones(word)
        if not phones or any(p not in vocabulary for p in phones):
            raise ValueError(f"无法安全推导「{word}」的发音")
        entries[word] = " ".join(phones)
    target = work / "english-dictionary.txt"
    target.write_text("\n".join(f"{word}\t{phones}" for word, phones in entries.items()), encoding="utf-8")
    return target, set(entries)


@lru_cache(maxsize=1)
def _korean():
    _offline_data()
    from g2pk2 import G2p
    from mecab import MeCab
    # Use the installed Windows wheel; upstream otherwise tries to run pip at runtime.
    class OfflineG2p(G2p):
        def check_mecab(self):
            pass
        def get_mecab(self):
            return MeCab()
    return OfflineG2p()


def contextual_groups(units, language, vocabulary, tokenize):
    from pypinyin import lazy_pinyin, Style
    text = "".join(u["text"] for u in units)
    if language == "zh":
        readings = lazy_pinyin(text, style=Style.NORMAL, errors=lambda s: list(s))
    elif language == "ko":
        readings = list(_korean()(text))
    elif language == "ja":
        from pykakasi import kakasi
        pieces = kakasi().convert(text)
        groups = [[] for _ in units]
        boundaries, end = [], 0
        for unit in units:
            end += len(unit["text"])
            boundaries.append(end)
        offset = 0
        for piece in pieces:
            end = offset + len(piece["orig"])
            index = next(i for i, boundary in enumerate(boundaries) if boundary > offset)
            if end > boundaries[index]:
                # A compound reading cannot be divided into kanji timings reliably.
                raise ValueError(f"请先合并「{piece['orig']}」为一个演唱单元，再生成日文草稿")
            groups[index].extend(tokenize(piece["hira"], vocabulary, language))
            offset = end
        if offset != len(text):
            raise ValueError("日文读音与原文无法安全映射")
        return [tuple(group) for group in groups]
    else:
        return [tokenize(u["text"], vocabulary, language) for u in units]
    if len(readings) != len(text):
        raise ValueError("读音转换改变了文字长度，无法安全映射字点；请检查数字或特殊读法")
    groups, offset = [], 0
    for unit in units:
        reading = readings[offset:offset + len(unit["text"])]
        offset += len(unit["text"])
        if language == "zh":
            tokens = tuple(p for p in reading if re.fullmatch("[a-z]+", p))
            groups.append(tokens if all(p in vocabulary for p in tokens) and not any(p.isalnum() and not re.fullmatch("[a-z]+", p) for p in reading) else ())
        else:
            groups.append(tokenize("".join(reading), vocabulary, language))
    return groups
