import os, sys, json
os.environ['TF_USE_LEGACY_KERAS']='1'; os.environ['TF_CPP_MIN_LOG_LEVEL']='3'
# 쓰는 법: python3 python_reference.py <Apple_Orange_Classifier 저장소를 받은 폴더>  (환경 변수 FRUIT_REPO 로도 줄 수 있다)
R=sys.argv[1] if len(sys.argv) > 1 else os.environ.get('FRUIT_REPO')
if not R: sys.exit('쓰는 법: python3 python_reference.py <Apple_Orange_Classifier 폴더>')
sys.path.insert(0,R)
import numpy as np, fruit_tools as ft
from PIL import Image, ImageOps
labels=ft.read_labels(); model=ft.load_model(labels)
out=[]; os.makedirs('site/px',exist_ok=True); os.makedirs('site/photos',exist_ok=True)
import shutil
n=0
for d in ['검증용사진','사과사진','오렌지사진','과일이아닌사진']:
    import pathlib; files,_=ft.list_folder(pathlib.Path(R)/d)
    for p in files:
        p=str(p)
        try: im=ft.open_rgb(p)
        except ft.PhotoError: continue
        im=ImageOps.fit(im,(224,224),Image.Resampling.LANCZOS)
        a=np.asarray(im).astype(np.float32)/127.0-1
        pr=model.predict(a[None],verbose=0)[0]
        n+=1; ext=os.path.splitext(p)[1].lower()
        im.save(f'site/px/{n}.png'); shutil.copy(p,f'site/photos/{n}{ext}')
        out.append({'n':n,'dir':d,'name':os.path.basename(p),'ext':ext,'probs':[float(x) for x in pr]})
json.dump({'labels':labels,'items':out},open('site/ref.json','w'),ensure_ascii=False)
print(len(out), labels)
