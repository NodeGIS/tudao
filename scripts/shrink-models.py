"""Make the big ONNX models smaller and quicker to load.

1. The batch size is fixed at 1 (the app never sends more). LaMa leaves it open, which makes
   ONNX Runtime rebuild thousands of shape steps on every load: 9.8 s to load, 2.4 s once fixed.
2. Each large float32 weight is stored as float16 to halve the download.

Each large float32 weight is saved as float16 followed by a Cast back to float32, so the model
still computes in float32: same speed, works on CPU and GPU, results differ only by weight rounding.
ONNX Runtime folds the Casts away when it loads the model.

Usage: python scripts/shrink-models.py <models dir> <out dir> [file ...]
"""
import sys, os
import numpy as np
import onnx
from onnx import helper, numpy_helper, TensorProto

MIN_ELEMS = 4096  # small tensors (biases, norms) stay float32


def shrink(src, dst):
    m = onnx.load(src, load_external_data=True)
    g = m.graph
    for v in list(g.input) + list(g.output):
        dims = v.type.tensor_type.shape.dim
        if dims and dims[0].dim_param:
            dims[0].ClearField('dim_param')
            dims[0].dim_value = 1
    keep, casts, done, saved = [], [], 0, 0
    for t in g.initializer:
        if t.data_type != TensorProto.FLOAT:
            keep.append(t); continue
        a = numpy_helper.to_array(t)
        if a.size < MIN_ELEMS or np.abs(a).max() > 60000:
            keep.append(t); continue
        h = numpy_helper.from_array(a.astype(np.float16), t.name + '__fp16')
        keep.append(h)
        casts.append(helper.make_node('Cast', [h.name], [t.name], to=TensorProto.FLOAT, name=t.name + '__cast'))
        done += 1
        saved += a.size * 2
    del g.initializer[:]
    g.initializer.extend(keep)
    # Weights can also live in Constant nodes.
    nodes = []
    for nd in g.node:
        t = nd.attribute[0].t if nd.op_type == 'Constant' and len(nd.attribute) == 1 and nd.attribute[0].name == 'value' else None
        if t is not None and t.data_type == TensorProto.FLOAT:
            a = numpy_helper.to_array(t)
            if a.size >= MIN_ELEMS and np.abs(a).max() <= 60000:
                out = nd.output[0]
                half = helper.make_node('Constant', [], [out + '__fp16'], value=numpy_helper.from_array(a.astype(np.float16)), name=nd.name + '__fp16')
                nodes += [half, helper.make_node('Cast', [half.output[0]], [out], to=TensorProto.FLOAT, name=nd.name + '__cast')]
                done += 1
                saved += a.size * 2
                continue
        nodes.append(nd)
    del g.node[:]
    g.node.extend(casts + nodes)
    external = os.path.exists(src + "_data")
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if os.path.exists(dst + '_data'):
        os.remove(dst + '_data')  # onnx.save appends to an existing data file
    if external:
        onnx.save(m, dst, save_as_external_data=True, all_tensors_to_one_file=True, location=os.path.basename(dst) + '_data', size_threshold=1024)
    else:
        onnx.save(m, dst)
    print(f'{os.path.basename(src)}: {done} weights to float16, {saved/2**20:.0f} MB smaller')


if __name__ == '__main__':
    src_dir, out_dir, *files = sys.argv[1:]
    for f in files:
        shrink(os.path.join(src_dir, f), os.path.join(out_dir, f))
