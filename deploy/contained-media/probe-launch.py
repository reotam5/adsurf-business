#!/usr/bin/python3
import json, os, subprocess, sys

with open('/etc/adsurf-dev-media/operator.json') as f:
    c = json.load(f)
args = [
    '/usr/bin/python3',
    '/opt/adsurf-dev-media/probe.py',
    '--root',
    '/var/lib/adsurf-dev-media/probe',
    '--socket',
    '/run/adsurf-dev-media/probe.sock',
    '--peer-uid',
    '10001',
    '--image',
    c['codec_image'],
]
os.execv(args[0], args)
