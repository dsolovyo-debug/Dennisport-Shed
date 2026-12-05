"""Mock of the Apps Script web app (same request/response contract as apps-script/Code.gs v2)."""
import json, hashlib, re, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROWS = []          # dicts
TYPES = ['pin', 'box', 'highlight', 'none']
CATS = ['Question', 'Change Request', 'Looks Good', 'Note']
FAIL = {'n': 0}    # number of next POSTs to fail (simulate offline)


def h(k):
    return hashlib.sha256(('shed-review:' + k).encode()).hexdigest()[:32]


class H(BaseHTTPRequestHandler):
    def _out(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path.startswith('/fail'):
            FAIL['n'] = int(self.path.split('=')[-1])
            return self._out({'ok': True})
        if self.path.startswith('/rows'):
            return self._out(ROWS)
        if self.path.startswith('/reply'):
            # /reply?id=..&text=..
            from urllib.parse import urlparse, parse_qs
            q = parse_qs(urlparse(self.path).query)
            for r in ROWS:
                if r['id'] == q['id'][0]:
                    r['response'] = q['text'][0]
                    r['status'] = 'Answered'
            return self._out({'ok': True})
        out = [dict((k, v) for k, v in r.items() if k != 'key') for r in ROWS if r['status'] != 'Deleted']
        return self._out({'ok': True, 'count': len(out), 'comments': out})

    def do_POST(self):
        n = int(self.headers.get('Content-Length', 0))
        raw = self.rfile.read(n).decode()
        if FAIL['n'] > 0:
            FAIL['n'] -= 1
            self.send_response(503)
            self.end_headers()
            return
        assert self.headers.get('Content-Type', '').startswith('text/plain'), self.headers.get('Content-Type')
        d = json.loads(raw)
        if d.get('action') == 'delete':
            for r in ROWS:
                if r['id'] == d.get('id'):
                    if h(d.get('deviceKey', '')) != r['key']:
                        return self._out({'ok': False, 'error': 'only the person who wrote a note can delete it'})
                    r['status'] = 'Deleted'
                    return self._out({'ok': True, 'deleted': r['id']})
            return self._out({'ok': True, 'note': 'not found'})
        for r in ROWS:
            if r['id'] == d['id']:
                return self._out({'ok': True, 'duplicate': True, 'markupNum': r['markupNum']})
        if not re.match(r'^[A-Z]{1,2}-\d{3}$', d.get('sheetId', '')):
            return self._out({'ok': False, 'error': 'bad sheet id'})
        t = d.get('markupType') if d.get('markupType') in TYPES else 'none'
        num = None
        if t != 'none':
            used = {r['markupNum'] for r in ROWS if r['sheetId'] == d['sheetId'] and r['status'] != 'Deleted' and r['markupNum']}
            want = int(d.get('markupNum') or 0)
            num = want if want > 0 and want not in used else (max(used) + 1 if used else 1)
        ts = time.strftime('%Y-%m-%d %H:%M') + ' ET'
        ROWS.append(dict(id=d['id'], timestamp=ts, batchRev=d.get('batchRev', ''), sheetId=d['sheetId'], sheetTitle=d.get('sheetTitle', ''),
                         markupNum=num, markupType=t, reviewer=d.get('reviewer', 'Family')[:60],
                         category=d.get('category') if d.get('category') in CATS else 'Note', text=d.get('text', '')[:4000],
                         geometry=d.get('geometry') if t != 'none' else None, status='New', response='', targetBuild='Rev C',
                         key=h(d.get('deviceKey', ''))))
        return self._out({'ok': True, 'id': d['id'], 'timestamp': ts, 'markupNum': num})


ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])), H).serve_forever()
