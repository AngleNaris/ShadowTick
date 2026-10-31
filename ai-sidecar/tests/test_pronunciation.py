import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from shadowtick_ai.pronunciation import contextual_groups, english_phones, extend_english_dictionary
from shadowtick_ai.sofa import _to_sofa_tokens

class PronunciationTests(unittest.TestCase):
    def test_real_offline_languages(self):
        with patch("nltk.download", side_effect=AssertionError("inference must stay offline")):
            self.assertEqual(english_phones("interstice"), ("ih", "n", "t", "er", "s", "t", "ih", "s"))
            units = [{"text": ch} for ch in "银行行长"]
            self.assertEqual(contextual_groups(units, "zh", {"yin", "hang", "zhang"}, _to_sofa_tokens), [("yin",), ("hang",), ("hang",), ("zhang",)])
            self.assertEqual(contextual_groups([{"text": "국물"}], "ko", {"g", "u", "NG", "m", "L"}, _to_sofa_tokens), [("g", "u", "NG", "m", "u", "L")])
            self.assertEqual(contextual_groups([{"text": "今日"}], "ja", {"kyo", "u"}, _to_sofa_tokens), [("kyo", "u")])
            with self.assertRaisesRegex(ValueError, "合并"):
                contextual_groups([{"text": "今"}, {"text": "日"}], "ja", {"kyo", "u"}, _to_sofa_tokens)

    def test_dictionary_extension_preserves_original(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "dictionary.txt"
            source.write_text("the\tdh ah", encoding="utf-8")
            phones = english_phones("interstice")
            (root / "config.yaml").write_text("vocab: {" + ", ".join(f"{p}: 1" for p in set(phones)) + "}", encoding="utf-8")
            target, vocabulary = extend_english_dictionary(source, ["THE INTERSTICE"], root)
            self.assertIn("interstice", vocabulary)
            self.assertIn("interstice\t" + " ".join(phones), target.read_text())
            self.assertEqual(source.read_text(), "the\tdh ah")
            with patch("shadowtick_ai.pronunciation.english_phones", side_effect=AssertionError("known word")):
                self.assertEqual(extend_english_dictionary(source, ["THE"], root)[0], source)

if __name__ == "__main__":
    unittest.main()
