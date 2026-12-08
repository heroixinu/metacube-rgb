"""Bundled system templates are read-only and isolated from user slots.

No call to real sysfs/WMI is made by these tests.
"""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from metacube_rgb.core import Device, MetaCubeError, Presets
from metacube_rgb.templates import system_templates, system_template, CATALOG
from metacube_rgb.web import Api, DemoDevice


class SystemTemplateTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.store=Presets(Path(self.tmp.name)/'user-presets.json')
        self.device=DemoDevice()
        self.api=Api(self.device,self.store,demo=True)

    def tearDown(self):
        self.tmp.cleanup()

    def test_bundled_catalog_all_values(self):
        templates=system_templates()
        self.assertEqual([p['name'] for p in templates],
                         ['玄机流光','极光微澜','子夜静守','暖烛书房','赛博脉冲','霜刃冰晶'])
        self.assertEqual([len(p['lighting']['colors']) for p in templates], [4,5,2,3,6,4])
        self.assertEqual([p['lighting']['mode'] for p in templates],
                         ['spin','breath','breath','steady','spin','steady'])
        self.assertEqual([p['lighting']['brightness'] for p in templates],
                         [182,156,78,130,208,156])
        self.assertEqual([p['lighting']['speed'] for p in templates],[2]*6)
        self.assertEqual([p['lighting']['direction'] for p in templates],[0,0,0,0,1,0])
        self.assertEqual(templates[0]['lighting']['colors'],['FF7A38','FFB454','38D9E8','2B6CFF'])
        self.assertEqual(templates[1]['lighting']['colors'],['00E6A8','22D3EE','3B82F6','6366F1','A855F7'])
        self.assertEqual(templates[2]['lighting']['colors'],['163A70','1E8AA8'])
        self.assertEqual(templates[3]['lighting']['colors'],['FF8C32','FFB35C','E05A2B'])
        self.assertEqual(templates[4]['lighting']['colors'],['FF1E8E','FF5E62','B938FF','4B4BFF','00E5FF','7A2BFF'])
        self.assertEqual(templates[5]['lighting']['colors'],['E8F4FF','8ED8FF','32B8E8','6C8EFF'])
        raw_slots=json.loads(CATALOG.read_text(encoding='utf-8'))['slots']
        self.assertEqual(len(raw_slots),6)
        self.assertTrue(all(slot is not None for slot in raw_slots))

    def test_system_catalog_never_uses_user_slots(self):
        before=self.store.export()
        remote=self.api.read('/api/templates')['templates']
        self.assertEqual(len(remote),6)
        with patch.object(self.device,'lighting',side_effect=AssertionError('Unexpected write')):
            self.api.read('/api/templates')
        self.assertEqual(self.store.export(),before)
        with self.assertRaises(KeyError):
            self.api.write('/api/templates/save',{'id':1,'name':'Oops'})
        self.assertEqual(self.store.export(),before)

    def test_preview_can_read_and_apply_without_mutating_user_presets(self):
        self.store.update(1,self.device.state(),'User original')
        original=self.store.export()
        self.device.settings.update({'lock_speed_to_safe': True})
        previous=self.device.state()['raw']
        payload=self.api.write('/api/templates/apply',{'id':2,'expected_raw':previous})
        self.assertEqual(payload['lighting']['colors'],system_template(2)['colors'])
        self.assertEqual(payload['lighting']['mode'],'breath')
        self.assertEqual(payload['lighting']['speed'],2)
        self.assertEqual(self.store.export(),original)
        self.assertTrue(payload['undo_available'])
        self.assertEqual(self.api.write('/api/lighting/undo',{})['lighting']['raw'],previous)

    def test_bad_template_id_is_rejected(self):
        for valid in range(1,7):
            with self.subTest(valid=valid):
                self.assertIn('colors',system_template(valid))
        for bad in (0,7,8,'bad',True):
            with self.subTest(bad=bad),self.assertRaises(MetaCubeError):
                system_template(bad)

    def test_custom_speed_blocked_even_when_applying_user_preset(self):
        self.store.update(1,{**self.device.state(), 'speed':8},'unsafe stored preset')
        # Actual policy is in Device.lighting. Use a fake sysfs state to check gate.
        wmi=Path(self.tmp.name)/'wmi';wmi.mkdir()
        param=Path(self.tmp.name)/'param';param.mkdir()
        (wmi/'ambient_raw').write_text(self.device.state()['raw']+'\n')
        (wmi/'ambient_apply').write_text('')
        (param/'allow_writes').write_text('Y\n')
        real=Device(wmi,param)
        real.settings.update({'lock_speed_to_safe': True})
        api=Api(real,self.store,demo=False)
        with patch.object(real,'_write',side_effect=AssertionError('No WMI write expected')):
            with self.assertRaisesRegex(MetaCubeError,'locked by the administrator'):
                api.write('/api/presets/apply',{'slot':1})
