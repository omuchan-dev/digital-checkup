"""web/promo.js の config.affiliateId に、affiliate.json の rakuten_id を書き込む（保守者向け）。
使い方: python -I tools/set_affiliate_id.py <affiliate.json のパス>
ID は画面にもログにも出さない。"""
import json, re, sys
from pathlib import Path

def main():
    if len(sys.argv) != 2:
        sys.exit('usage: set_affiliate_id.py <affiliate.json>')
    rid = str(json.loads(Path(sys.argv[1]).read_text(encoding='utf-8')).get('rakuten_id', '')).strip()
    if not re.fullmatch(r'[A-Za-z0-9._-]+', rid):
        sys.exit('rakuten_id is missing or has unexpected characters')
    p = Path(__file__).resolve().parent.parent / 'web' / 'promo.js'
    s = p.read_text(encoding='utf-8')
    s2, n = re.subn(r"affiliateId: '[^']*'", lambda m: "affiliateId: '" + rid + "'", s, count=1)
    if n != 1:
        sys.exit('affiliateId not found in promo.js')
    p.write_text(s2, encoding='utf-8', newline='')
    print('ok: affiliateId set (not shown)')

main()
