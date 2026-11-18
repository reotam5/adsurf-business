# Shared final promotion gate. No product imports or side effects.
def require_clean_watchdog(evidence,owner,watchdog_exit,watchdog_report):
    assert owner.get('frozenCheckpointsMeasured')is True,'no provisional frozen checkpoints'
    assert watchdog_exit==0,'watchdog did not close normally'
    assert watchdog_report.get('status')=='WATCHDOG_STOPPED_WITHOUT_LATCH','watchdog final sample unverified'
    assert not(evidence/'stage-storage-failure.json').exists(),'host storage latch overrides success'
    return True
