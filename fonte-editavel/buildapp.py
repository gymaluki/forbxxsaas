# Gera o index.html do painel a partir de app.src.html, embutindo as imagens.
# Uso: python buildapp.py   (de qualquer pasta; os caminhos sao relativos a este arquivo)
import base64, os

A = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(A, '..', 'index.html')


def uri(nome, tipo):
    with open(os.path.join(A, 'assets', nome), 'rb') as f:
        return 'data:image/%s;base64,' % tipo + base64.b64encode(f.read()).decode()


s = open(os.path.join(A, 'app.src.html'), encoding='utf-8').read()
for i in range(1, 9):
    s = s.replace('__p%d__' % i, uri('p%d.jpg' % i, 'jpeg'))
# logo2-p / simbolo-p: versoes reduzidas (160px de altura) de logo2.png e simbolo.png
s = s.replace('__logo2__', uri('logo2-p.png', 'png'))
s = s.replace('__simbolo__', uri('simbolo-p.png', 'png'))
s = s.replace('__logo__', uri('logo.png', 'png'))
for k in ('ml', 'shopee'):
    s = s.replace('__%s__' % k, uri(k + '.png', 'png'))
open(OUT, 'w', encoding='utf-8').write(s)
print('index.html gerado:', os.path.normpath(OUT))
