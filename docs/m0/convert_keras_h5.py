import os, sys
from unittest.mock import MagicMock
os.environ['TF_USE_LEGACY_KERAS']='1'; os.environ['TF_CPP_MIN_LOG_LEVEL']='3'
for m in ['tensorflow_decision_forests','jax','jax.experimental','jax.experimental.jax2tf','jax.numpy','flax','jaxlib','tensorflow_hub']:
    sys.modules[m]=MagicMock()
from tensorflowjs.converters import keras_h5_conversion as c
import h5py, json
# 쓰는 법: python3 convert_keras_h5.py <keras_model.h5 경로> [결과 폴더, 기본 site/sample]
if len(sys.argv) < 2: sys.exit(__doc__ or '쓰는 법: python3 convert_keras_h5.py <keras_model.h5 경로> [결과 폴더]')
src=sys.argv[1]; out=sys.argv[2] if len(sys.argv) > 2 else 'site/sample'
f=h5py.File(src,'r'); print('keras_version', f.attrs.get('keras_version'), 'backend', f.attrs.get('backend'))
model_json, groups = c.h5_merged_saved_model_to_tfjs_format(f)
os.makedirs(out, exist_ok=True); c.write_artifacts(model_json, groups, out)
print({k:os.path.getsize(os.path.join(out,k)) for k in os.listdir(out)})
m=json.load(open(os.path.join(out,'model.json'))); print(list(m.keys()), m.get('format'), m.get('convertedBy'), json.dumps(m['modelTopology'])[:160])
