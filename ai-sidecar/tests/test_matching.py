from __future__ import annotations

import unittest

from shadowtick_ai.matching import TimedWord, find_trusted_anchors


class TrustedAnchorTests(unittest.TestCase):
    def test_matches_english_japanese_and_korean_by_characters(self) -> None:
        lines = [
            {"id": "en", "text": "Falling through the starlight"},
            {"id": "ja", "text": "夜空に星が光る"},
            {"id": "ko", "text": "별빛 아래 너와 나"},
        ]
        words = [
            TimedWord(" Falling through", 1.0, 2.0, 0.96),
            TimedWord(" the starlight", 2.0, 3.0, 0.95),
            TimedWord("夜空に", 4.0, 5.0, 0.97),
            TimedWord("星が光る", 5.0, 6.0, 0.96),
            TimedWord("별빛 아래", 7.0, 8.0, 0.95),
            TimedWord("너와 나", 8.0, 9.0, 0.96),
        ]

        anchors = find_trusted_anchors(lines, words)

        self.assertEqual([anchor["id"] for anchor in anchors], ["en", "ja", "ko"])

    def test_unrecognized_line_does_not_consume_words(self) -> None:
        lines = [
            {"id": "a", "text": "星河在脚下散开"},
            {"id": "b", "text": "完全没有被识别"},
            {"id": "c", "text": "我们是粒子也是观测者"},
        ]
        words = [
            TimedWord("星河在脚下散开", 10.0, 12.0, 0.96),
            TimedWord("无关内容", 20.0, 21.0, 0.92),
            TimedWord("我们是粒子", 30.0, 31.0, 0.94),
            TimedWord("也是观测者", 31.0, 32.0, 0.93),
        ]

        anchors = find_trusted_anchors(lines, words)

        self.assertEqual([anchor["id"] for anchor in anchors], ["a", "c"])
        self.assertEqual([anchor["lineIndex"] for anchor in anchors], [0, 2])
        self.assertEqual(anchors[0]["startMs"], 10_000)
        self.assertEqual(anchors[1]["startMs"], 30_000)

    def test_low_probability_matches_are_rejected(self) -> None:
        lines = [
            {"id": "a", "text": "星河在脚下散开"},
            {"id": "b", "text": "我们站在边界上"},
        ]
        words = [
            TimedWord("星河在脚下散开", 10.0, 12.0, 0.1),
            TimedWord("我们站在边界上", 20.0, 22.0, 0.2),
        ]

        self.assertEqual(find_trusted_anchors(lines, words), [])

    def test_single_trusted_anchor_is_preserved(self) -> None:
        lines = [
            {"id": "a", "text": "完全没有被识别"},
            {"id": "b", "text": "愿我成为你的星辰"},
            {"id": "c", "text": "这一句也没有被识别"},
        ]
        words = [TimedWord("愿我成为你的星辰", 10.0, 12.0, 0.96)]

        anchors = find_trusted_anchors(lines, words)

        self.assertEqual([anchor["id"] for anchor in anchors], ["b"])
        self.assertEqual(anchors[0]["startMs"], 10_000)

    def test_unique_short_exact_match_is_anchor(self) -> None:
        anchors = find_trusted_anchors(
            [{"id": "a", "text": "我爱你"}],
            [TimedWord("我爱你", 1.0, 2.0, 0.96)],
        )
        self.assertEqual([anchor["id"] for anchor in anchors], ["a"])

    def test_repeated_short_phrase_uses_long_context_to_disambiguate(self) -> None:
        lines = [
            {"id": "before", "text": "前面的长句甲"},
            {"id": "short", "text": "我爱你"},
            {"id": "after", "text": "后面的长句乙"},
        ]
        words = [
            TimedWord("我爱你", 0, .5, .96),
            TimedWord("前面的长句甲", 1, 2, .96), TimedWord("我爱你", 2, 3, .96),
            TimedWord("后面的长句乙", 4, 5, .96),
        ]
        self.assertEqual([a["id"] for a in find_trusted_anchors(lines, words)],
                         ["before", "short", "after"])

    def test_short_low_confidence_and_competing_lines_are_rejected(self):
        line = {"id": "a", "text": "我爱你"}
        self.assertEqual(find_trusted_anchors([line], [TimedWord("我爱你", 1, 2, .1)]), [])
        self.assertEqual(find_trusted_anchors([line, {**line, 'id': 'b'}], [TimedWord("我爱你", 1, 2, .99)]), [])

    def test_short_lines_never_reverse_word_order(self):
        lines = [{'id': 'a', 'text': '你好'}, {'id': 'b', 'text': '再见'}]
        words = [TimedWord('再见', 1, 2, .99), TimedWord('你好', 3, 4, .99)]
        self.assertEqual([a['id'] for a in find_trusted_anchors(lines, words)], ['a'])

    def test_repeated_short_phrase_without_context_is_rejected(self) -> None:
        lines = [{"id": "a", "text": "我爱你"}]
        words = [TimedWord("我爱你", 1, 2, .96), TimedWord("我爱你", 3, 4, .96)]
        self.assertEqual(find_trusted_anchors(lines, words), [])


if __name__ == "__main__":
    unittest.main()
