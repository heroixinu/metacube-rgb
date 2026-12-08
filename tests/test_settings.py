"""Tests for unified persistent settings, Web config API, boot restore, and CLI config."""
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from metacube_rgb import cli
from metacube_rgb.core import (
    DEFAULT_SETTINGS, Device, MetaCubeError, Presets, Settings,
    apply_boot_config, read_boot_config_full, save_boot_config,
)
from metacube_rgb.web import Api, DemoDevice

CURRENT_RAW = '0080000f020150dcfa00000030ff00ffbb002266ff000000a002000000000000'


class SettingsAndWebConfigTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.wmi = self.root / 'wmi'
        self.wmi.mkdir()
        self.params = self.root / 'params'
        self.params.mkdir()
        (self.wmi / 'ambient_raw').write_text(CURRENT_RAW + '\n')
        (self.wmi / 'ambient_apply').write_text('')
        (self.wmi / 'oem_button_brightness').write_text('2\n')
        (self.params / 'allow_writes').write_text('Y\n')
        self.device = Device(self.wmi, self.params)
        self.presets = Presets(self.root / 'presets.json')
        self.boot_path = self.root / 'boot.conf'
        self.api = Api(
            self.device, self.presets, demo=False,
            active_host='0.0.0.0', active_port=8765, boot_config_path=self.boot_path,
        )

    def test_settings_validation_and_persistence(self):
        s = Settings(self.root / 's.json')
        self.assertEqual(s.read(), DEFAULT_SETTINGS)
        updated = s.update({'web_host': '192.168.18.99', 'web_port': 9000, 'lock_speed_to_safe': True})
        self.assertEqual(updated['web_host'], '192.168.18.99')
        self.assertEqual(updated['web_port'], 9000)
        self.assertTrue(updated['lock_speed_to_safe'])
        self.assertEqual(s.read()['web_port'], 9000)
        for bad in (
            {'unknown_key': 1},
            {'web_host': 'not-an-ip'},
            {'web_port': 0},
            {'web_port': 70000},
            {'web_port': True},
            {'firmware_writes': 'yes'},
        ):
            with self.subTest(bad=bad), self.assertRaises(MetaCubeError):
                s.update(bad)
        self.assertEqual(s.reset(), DEFAULT_SETTINGS)

    def test_api_settings_syncs_kernel_allow_writes_and_restart_flag(self):
        res = self.api.read('/api/settings')
        self.assertFalse(res['runtime']['restart_required'])
        self.assertTrue(res['runtime']['kernel_writable'])

        res2 = self.api.write('/api/settings', {'web_host': '127.0.0.1', 'web_port': 9876, 'firmware_writes': False})
        self.assertTrue(res2['runtime']['restart_required'])
        self.assertFalse(res2['settings']['firmware_writes'])
        self.assertEqual((self.params / 'allow_writes').read_text().strip(), '0')
        self.assertFalse(self.device.state()['writable'])
        with self.assertRaisesRegex(MetaCubeError, 'allow_writes|disabled'):
            self.device.lighting({'brightness': 120})

        res3 = self.api.write('/api/settings', {'reset': True})
        self.assertEqual(res3['settings'], DEFAULT_SETTINGS)
        self.assertEqual((self.params / 'allow_writes').read_text().strip(), '1')
        self.assertTrue(self.device.state()['writable'])

    def test_boot_config_includes_button_brightness_and_restores_both(self):
        with patch('os.geteuid', return_value=0, create=True):
            saved = self.api.write('/api/boot-config/save', {})
        boot = saved['boot_config']
        self.assertTrue(boot['exists'])
        self.assertEqual(boot['button_brightness'], 2)

        def fake_write(attr, val):
            if attr == 'ambient_apply':
                parts = val.split(' ')
                data = bytearray.fromhex((self.wmi / 'ambient_raw').read_text().strip())
                data[4] = int(parts[0])
                data[24:29] = bytes(int(v) for v in (parts[1], *parts[2:6]))
                colors = parts[6].split(',')
                data[5] = len(colors)
                data[6:24] = bytes.fromhex(''.join(colors)).ljust(18, b'\0')
                (self.wmi / 'ambient_raw').write_text(data.hex())
            elif attr == 'oem_button_brightness':
                (self.wmi / 'oem_button_brightness').write_text(val + '\n')

        with patch.object(self.device, '_write', side_effect=fake_write):
            self.device.lighting({'mode': 'steady', 'colors': ['FF0000']})
            self.device.platform('button_brightness', 0)
            applied = self.api.write('/api/boot-config/apply', {})
        self.assertEqual(applied['lighting']['mode'], 'breath')
        self.assertEqual(applied['button_brightness']['value'], 2)
        self.assertTrue(applied['undo_available'])

        # Test /api/history and /api/history/restore
        hist = self.api.read('/api/history')['entries']
        self.assertGreaterEqual(len(hist), 2)
        with patch.object(self.device, '_write', side_effect=fake_write):
            restored = self.api.write('/api/history/restore', {'index': 1})
        self.assertEqual(restored['lighting']['mode'], 'steady')

    def test_demo_settings_and_history_in_memory(self):
        demo_api = Api(DemoDevice(), self.presets, demo=True)
        res = demo_api.write('/api/settings', {'lock_speed_to_safe': True, 'turbo_never_tips': True})
        self.assertTrue(res['settings']['lock_speed_to_safe'])
        self.assertTrue(res['settings']['turbo_never_tips'])
        with self.assertRaisesRegex(MetaCubeError, 'locked'):
            demo_api.write('/api/lighting', {'speed': 5})
        demo_api.write('/api/settings', {'lock_speed_to_safe': False})
        demo_api.write('/api/lighting', {'speed': 5})
        hist = demo_api.read('/api/history')['entries']
        self.assertEqual(len(hist), 1)
        demo_api.write('/api/history/restore', {'index': 1})
        self.assertEqual(demo_api.read('/api/status')['lighting']['speed'], 2)

    def test_cli_config_and_web_uses_saved_settings(self):
        buf = io.StringIO()
        with patch.object(cli, 'Device', return_value=self.device), patch('sys.stdout', buf):
            self.assertEqual(cli.main(['config', 'set', 'web_port', '9123']), 0)
            self.assertEqual(cli.main(['config', 'set', 'lock_speed_to_safe', 'true']), 0)
        self.assertEqual(self.device.settings.read()['web_port'], 9123)
        self.assertTrue(self.device.settings.read()['lock_speed_to_safe'])

        with patch.dict(os.environ, {}, clear=True), \
             patch.object(cli, 'Device', return_value=self.device), \
             patch.object(cli, 'serve') as serve:
            self.assertEqual(cli.main(['web', '--demo']), 0)
            self.assertEqual(serve.call_args.args[:2], ('0.0.0.0', 9123))


if __name__ == '__main__':
    unittest.main()
