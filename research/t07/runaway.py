# T07 throwaway: the same trouble as Python tests would cause it.
import multiprocessing
import os
import subprocess
import sys
import time


def beat(folder):
    end = time.time() + 60
    while time.time() < end:
        with open(os.path.join(folder, f"{os.getpid()}.beat"), "a") as handle:
            handle.write(".")
        time.sleep(0.05)


def start(role, folder, detached=False):
    options = {}
    if detached and os.name == "nt":
        options["creationflags"] = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
    elif detached:
        options["start_new_session"] = True
    return subprocess.Popen([sys.executable, __file__, role, folder], **options)


if __name__ == "__main__":
    role, folder = sys.argv[1], sys.argv[2]
    # "leave-..." roles exit at once, so what they started has no living parent.
    if role.startswith("leave-"):
        start("sleeper", folder, detached=role == "leave-detached")
        os._exit(0)
    if role == "multiprocessing":
        for _ in range(2):
            multiprocessing.Process(target=beat, args=(folder,)).start()
    elif role == "new-session":
        start("sleeper", folder, detached=True)
    elif role == "orphan":
        start("leave-behind", folder).wait()
    elif role == "detached-orphan":
        start("leave-detached", folder).wait()
    beat(folder)
