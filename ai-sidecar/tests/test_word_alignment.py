from pathlib import Path
import tempfile
import unittest
import wave
from unittest.mock import patch

import textgrid

from shadowtick_ai.word_alignment import _check_audio, align_word_request, read_word_intervals, validate_word_request, validate_word_lines, word_language
from shadowtick_ai.sofa import _run_sofa_inference


class WordAlignmentTests(unittest.TestCase):
    def test_request_bounds_and_source_contract(self):
        request = {"durationMs": 5000, "lines": [{"id": "a", "text": "你好", "startMs": 1000, "endMs": 3000,
                   "units": [{"id": "0", "text": "你"}, {"id": "1", "text": "好"}]}]}
        self.assertEqual(len(validate_word_request(request)[1]), 2)
        for invalid in (-1, 3000, float('nan'), True):
            request['lines'][0]['startMs'] = invalid
            with self.assertRaises(ValueError):
                validate_word_request(request)
        request['lines'][0]['startMs'] = 1000
        request['lines'][0]['units'][1]['text'] = '错'
        with self.assertRaises(ValueError):
            validate_word_request(request)

    def test_exact_units_gaps_and_short_units(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'line.TextGrid'
            grid = textgrid.TextGrid()
            tier = textgrid.IntervalTier(name='words')
            for start, end, mark in [(0, .1, 'SP'), (.1, .15, 'ni'), (.15, .4, 'AP'), (.4, .9, 'hao')]:
                tier.add(start, end, mark)
            grid.append(tier)
            grid.write(str(path))
            units = [{'id': '0', 'text': '你，'}, {'id': '1', 'text': '好'}]
            result = read_word_intervals(path, units, [('ni',), ('hao',)], 1000, .8)
            self.assertEqual([(w['startMs'], w['endMs']) for w in result], [(100, 150), (400, 900)])
            self.assertTrue(all(w['source'] == 'ai' and w['review'] for w in result))
            for groups, duration, confidence in [([('hao',), ('ni',)], 1000, .8), ([('ni',), ('hao',)], 800, .8), ([('ni',), ('hao',)], 1000, .1), ([('ni',), ('hao',)], 1000, float('nan'))]:
                with self.assertRaises(ValueError):
                    read_word_intervals(path, units, groups, duration, confidence)
            merged = read_word_intervals(path, [{'id': '0', 'text': '你好'}], [('ni', 'hao')], 1000, .8)
            self.assertEqual((merged[0]['startMs'], merged[0]['endMs']), (100, 900))

    def test_short_language_detection(self):
        for text, language in [('你', 'zh'), ('I', 'en'), ('が', 'ja'), ('별', 'ko')]:
            self.assertEqual(word_language(text), language)
        for text in ['你2', '你好 Hello']:
            with self.assertRaises(ValueError):
                word_language(text)

    def test_unknown_pronunciation_names_the_unit(self):
        with tempfile.TemporaryDirectory() as temp:
            media = Path(temp) / 'input.wav'
            media.touch()
            request = {'requestId': 'test', 'mediaPath': str(media), 'durationMs': 1000,
                       'lines': [{'id': 'one', 'text': 'THE INTERSTICE', 'startMs': 0, 'endMs': 1000,
                                  'units': [{'id': 'a', 'text': 'THE '}, {'id': 'b', 'text': 'INTERSTICE'}]}]}
            with patch('shadowtick_ai.pronunciation.extend_english_dictionary', return_value=(None, {'the'})), \
                 patch('shadowtick_ai.word_alignment._resolve_sofa_model', return_value=(None, Path('model.onnx'), None, None, {'the'})), \
                 patch('shadowtick_ai.word_alignment._run_sofa_inference') as infer:
                with self.assertRaisesRegex(ValueError, '发音词典无法处理「INTERSTICE」'):
                    align_word_request(request, lambda event: None)
                infer.assert_not_called()

    def test_audio_check_reads_bounded_blocks_and_stops_at_first_sound(self):
        with patch("shadowtick_ai.word_alignment.wave.open") as opened:
            audio = opened.return_value.__enter__.return_value
            audio.readframes.side_effect = [b"\0\0" * 32_768, b"\x20\0", AssertionError("read past sound")]
            _check_audio(Path("中文 路径.wav"))
            self.assertEqual([item.args for item in audio.readframes.call_args_list], [(32_768,), (32_768,)])

    def test_silence_does_not_run_inference(self):
        with tempfile.TemporaryDirectory() as temp:
            media = Path(temp) / 'input.wav'
            media.touch()
            def extract(_ffmpeg, _source, destination, _start, _end):
                with wave.open(str(destination), 'wb') as audio:
                    audio.setparams((1, 2, 44100, 0, 'NONE', 'not compressed'))
                    audio.writeframes(b'\0\0' * 44100)
            request = {'requestId': 'test', 'mediaPath': str(media), 'durationMs': 1000,
                       'lines': [{'id': 'one', 'text': '你', 'startMs': 0, 'endMs': 1000, 'units': [{'id': 'a', 'text': '你'}]}]}
            with patch('shadowtick_ai.word_alignment._resolve_sofa_model', return_value=(None, None, None, None, {'ni'})), \
                 patch('shadowtick_ai.word_alignment._extract_segment', side_effect=extract), \
                 patch('shadowtick_ai.pipeline._resolve_ffmpeg', return_value='ffmpeg'), \
                 patch('shadowtick_ai.word_alignment._run_sofa_inference') as infer:
                with self.assertRaisesRegex(ValueError, '没有可用声音'):
                    align_word_request(request, lambda event: None)
                infer.assert_not_called()

    def test_batch_separates_once_streams_results_and_preserves_partial_failure(self):
        with tempfile.TemporaryDirectory() as temp:
            media = Path(temp) / 'input.wav'
            media.touch()
            lines = [{'id': str(i), 'text': '你', 'startMs': i * 1000, 'endMs': (i + 1) * 1000,
                      'units': [{'id': f'w{i}', 'text': '你'}]} for i in range(3)]
            request = {'requestId': 'batch', 'mediaPath': str(media), 'durationMs': 3000, 'lines': lines}
            events, runtimes = [], []

            def extract(_ffmpeg, _source, destination, _start, _end):
                with wave.open(str(destination), 'wb') as audio:
                    audio.setparams((1, 2, 44100, 0, 'NONE', 'not compressed'))
                    audio.writeframes(b'\x00\x10' * 44100)

            def infer(_root, _model, segment_root, _dictionary, _g2p, runtime):
                runtimes.append(runtime)
                if len(runtimes) == 2:
                    raise ValueError('test inference failure')
                folder = segment_root / 'current'
                (folder / 'confidence').mkdir()
                (folder / 'confidence' / 'confidence.csv').write_text('name,confidence\nline,0.9\n')
                (folder / 'TextGrid').mkdir()
                grid = textgrid.TextGrid()
                tier = textgrid.IntervalTier(name='words')
                tier.add(.1, .8, 'ni')
                grid.append(tier)
                grid.write(str(folder / 'TextGrid' / 'line.TextGrid'))

            with patch('shadowtick_ai.word_alignment._resolve_sofa_model', return_value=(None, None, None, None, {'ni'})) as resolve, \
                 patch('shadowtick_ai.word_alignment._extract_segment', side_effect=extract), \
                 patch('shadowtick_ai.pipeline._resolve_ffmpeg', return_value='ffmpeg'), \
                 patch('shadowtick_ai.pipeline._resolve_separator_runtime', return_value=('cpu', [])), \
                 patch('shadowtick_ai.pipeline._separate_vocals', side_effect=lambda clip, *_: (clip, [], 'cpu')) as separate, \
                 patch('shadowtick_ai.word_alignment._run_sofa_inference', side_effect=infer):
                result = align_word_request(request, events.append)
            self.assertEqual(separate.call_count, 1)
            self.assertEqual(resolve.call_count, 1)
            self.assertTrue(all(runtime is runtimes[0] for runtime in runtimes))
            self.assertEqual([r['id'] for r in result['results']], ['0', '2'])
            self.assertEqual(result['failures'][0]['id'], '1')
            self.assertEqual([e['id'] for e in events if e['type'] == 'word-result'], ['0', '2'])
            request['lines'] = [lines[0], lines[0]]
            with self.assertRaisesRegex(ValueError, 'ID 重复'):
                validate_word_lines(request)

    def test_sofa_runtime_reuses_model_session_and_releases_on_language_change(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'onnx_infer.py').write_text(
                'from types import SimpleNamespace\n'
                'loads = []\n'
                'def create_session(path):\n    loads.append(path)\n    return object()\n'
                'def callback(**kwargs):\n    create_session(kwargs["onnx"])\n'
                'infer = SimpleNamespace(callback=callback)\n', encoding='utf-8')
            runtime = {}
            for name in ('zh.onnx', 'zh.onnx', 'en.onnx'):
                _run_sofa_inference(root, root / name, root, None, 'Dictionary', runtime=runtime)
            self.assertEqual(runtime['module'].loads, [str(root / 'zh.onnx'), str(root / 'en.onnx')])


if __name__ == '__main__':
    unittest.main()
