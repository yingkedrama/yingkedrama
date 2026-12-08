// Bounded, read-only kernel/network statistics; omit peer addresses and URLs.
export const transportProbeScript = String.raw`python3 - <<'PY'
import datetime, json, os, re, subprocess, time
from pathlib import Path

def command(args):
    try:
        p = subprocess.run(args, capture_output=True, text=True, timeout=5)
        return p.stdout.strip() if p.returncode == 0 else 'unavailable'
    except (OSError, subprocess.TimeoutExpired): return 'unavailable'

def counters():
    result = {}
    for file, section, names in [('/proc/net/snmp', 'Tcp:', ['OutSegs', 'RetransSegs']),
        ('/proc/net/netstat', 'TcpExt:', ['TCPSynRetrans', 'TCPTimeouts', 'TCPFastRetrans'])]:
        lines = Path(file).read_text().splitlines()
        for index, line in enumerate(lines[:-1]):
            if line.startswith(section):
                values = dict(zip(line.split()[1:], map(int, lines[index+1].split()[1:])))
                result.update({name: values.get(name, 0) for name in names})
                break
    return result

report = {'checked_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
          'load_average': list(os.getloadavg()),
          'kernel': command(['uname', '-r']),
          'tcp_settings': command(['sysctl', 'net.ipv4.tcp_congestion_control',
             'net.ipv4.tcp_available_congestion_control', 'net.ipv4.tcp_mtu_probing',
             'net.core.default_qdisc']),
          'bbr_module_available': command(['modinfo', '-F', 'filename', 'tcp_bbr']) != 'unavailable',
          'qdisc': command(['tc', '-s', 'qdisc', 'show']), 'samples': []}
before = counters()
for _ in range(4):
    raw = command(['ss', '-tin', 'state', 'established', '( sport = :443 )'])
    sockets = []
    for line in raw.splitlines():
        if not line[:1].isspace() or 'cwnd:' not in line: continue
        fields = {}
        for key in ['rtt', 'rto', 'cwnd', 'bytes_sent', 'bytes_acked', 'bytes_retrans',
                    'mss', 'pmtu', 'retrans', 'rwnd_limited', 'sndbuf_limited', 'busy']:
            match = re.search(r'\b' + key + r':([^\s]+)', line)
            if match: fields[key] = match.group(1)
        sockets.append(fields)
    report['samples'].append({'time': time.time(), 'sockets': sockets})
    time.sleep(1)
after = counters()
report['tcp_counter_delta'] = {key: after[key]-before[key] for key in before}
report['limits'] = 'Four-second host-wide sample; no peer IPs, request URLs, tokens or traffic content.'
print(json.dumps(report))
PY
`;
