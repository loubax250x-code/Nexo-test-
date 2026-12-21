#!/usr/bin/env python3
"""Assemble la webcam en un seul fichier HTML autonome (CSS et modules JS intégrés).
Usage : python3 tools/bundle.py  →  webcam-chalet-vosges.html"""
import re, os
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
js = os.path.join(root, 'js')
mods, deps = {}, {}
for f in sorted(os.listdir(js)):
    if f.endswith('.js'):
        name = f[:-3]; src = open(os.path.join(js, f), encoding='utf-8').read()
        mods[name] = src
        deps[name] = re.findall(r"^import [^;]*? from '\./(\w+)\.js';", src, re.M)
order, seen = [], set()
def visit(n):
    if n in seen: return
    seen.add(n)
    for d in deps[n]: visit(d)
    order.append(n)
for n in sorted(mods): visit(n)
out = ['const __m = {};']
for n in order:
    src = mods[n]
    def imp(m):
        names = [x.strip() for x in m.group(1).split(',') if x.strip()]
        names = [x.replace(' as ', ': ') for x in names]
        return 'const { %s } = __m[%r];' % (', '.join(names), m.group(2))
    src = re.sub(r"^import \{([^}]*)\} from '\./(\w+)\.js';", imp, src, flags=re.M)
    exported = re.findall(r'^export (?:async )?(?:function\*?|class)\s+(\w+)', src, re.M)
    # const / let : tous les déclarateurs de l'instruction (ex. « export const A = 1, B = 2; »)
    for m in re.finditer(r'^export (?:const|let)\s+', src, re.M):
        i, depth, start, q = m.end(), 0, m.end(), None
        while i < len(src):
            c = src[i]
            if q:
                if c == '\\': i += 1
                elif c == q: q = None
            elif c in '\'"`': q = c
            elif c in '([{': depth += 1
            elif c in ')]}': depth -= 1
            if not q and depth == 0 and c in ',;':
                name = re.match(r'\s*(\w+)', src[start:i])
                if name: exported.append(name.group(1))
                start = i + 1
                if c == ';': break
            i += 1
    for grp in re.findall(r'^export \{([^}]*)\};?', src, re.M):
        exported += [x.strip() for x in grp.split(',') if x.strip()]
    src = re.sub(r'^export \{[^}]*\};?\s*$', '', src, flags=re.M)
    src = re.sub(r'^export (?=(async )?(function|const|let|class))', '', src, flags=re.M)
    out.append('// ===== %s.js =====\n__m[%r] = (() => {\n%s\nreturn { %s };\n})();' % (n, n, src, ', '.join(exported)))
html = open(os.path.join(root, 'index.html'), encoding='utf-8').read()
css = open(os.path.join(root, 'style.css'), encoding='utf-8').read()
html = html.replace('<link rel="stylesheet" href="style.css">', '<style>\n' + css + '\n</style>')
bundle = '\n'.join(out).replace('</script', '<\\/script')
html = html.replace('<script type="module" src="js/main.js"></script>', '<script type="module">\n' + bundle + '\n</script>')
dst = os.path.join(root, 'webcam-chalet-vosges.html')
open(dst, 'w', encoding='utf-8').write(html)
print(dst, len(html), 'octets, ordre :', ' '.join(order))
