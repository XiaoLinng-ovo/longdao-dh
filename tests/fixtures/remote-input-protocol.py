"""Exercise execution acknowledgments without opening a browser or external page."""
import json
import sys
import time

for line in sys.stdin:
    command = json.loads(line)
    if command['type'] == 'close':
        break
    phase = command.get('phase')
    if phase == 'down':
        print(json.dumps({'type': 'interaction_ok', 'requestId': 'unrelated'}), flush=True)
        time.sleep(0.2)
        print(json.dumps({'type': 'interaction_ok', 'requestId': command['requestId']}), flush=True)
    elif phase == 'move':
        print(json.dumps({'type': 'interaction_error', 'requestId': command['requestId']}), flush=True)
    # Deliberately withhold the release acknowledgment to test the timeout.
