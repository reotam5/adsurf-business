# Pure deadline policy shared by synthetic launcher and tiny control inputs.
def budget_left(now,work_end,total_end,teardown=False,seconds=5):
    limit=total_end if teardown else work_end
    left=limit-now
    assert left>0,'finite fixture work/teardown deadline'
    return min(seconds,left)
def case_admissible(now,work_end):
    return work_end-now>=100
