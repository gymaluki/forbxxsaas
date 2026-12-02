import base64
s=open('/home/claude/fornecedor/app.src.html',encoding='utf-8').read()
for i in range(1,9):
    s=s.replace('__p%d__'%i,'data:image/jpeg;base64,'+base64.b64encode(open('/home/claude/fornecedor/assets/p%d.jpg'%i,'rb').read()).decode())
s=s.replace('__logo2__','data:image/png;base64,'+base64.b64encode(open('/home/claude/fornecedor/assets/logo2.png','rb').read()).decode())
s=s.replace('__logo__','data:image/png;base64,'+base64.b64encode(open('/home/claude/fornecedor/assets/logo.png','rb').read()).decode())
for k,f in (('ml','ml'),('shopee','shopee')):
    s=s.replace('__%s__'%k,'data:image/png;base64,'+base64.b64encode(open('/home/claude/fornecedor/assets/%s.png'%f,'rb').read()).decode())
open('/home/claude/fornecedor/app.html','w',encoding='utf-8').write(s)
