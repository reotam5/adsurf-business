import os,pathlib,runpy
O=pathlib.Path(os.environ['RUNNER_TEMP'])/'ved-candidate-install-evidence'
runpy.run_path(str(pathlib.Path(__file__).resolve().parent/'pin-evidence.py'))['pin'](O)
