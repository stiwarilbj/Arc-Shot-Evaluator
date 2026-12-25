"""Export a checkpoint to ONNX with half-precision weights. export.py checkpoint out.onnx"""

import sys
import hashlib
import numpy as np
import torch
import onnx
import warnings
from onnx import numpy_helper, helper, TensorProto

from net import Net

warnings.filterwarnings("ignore")
net = Net()
net.load_state_dict(torch.load(sys.argv[1], weights_only=True))
net.eval()
x = torch.rand(1, 3, 320, 448)
out = sys.argv[2]
torch.onnx.export(
    net,
    x,
    out,
    opset_version=17,
    input_names=["image"],
    output_names=["court"],
    dynamic_axes={"image": {2: "height", 3: "width"}, "court": {2: "rows", 3: "columns"}},
    do_constant_folding=True,
    dynamo=False,
)
m = onnx.load(out)
g = m.graph
keep = []
casts = []
for t in g.initializer:
    a = numpy_helper.to_array(t)
    if a.dtype == np.float32 and a.size > 64:
        assert np.abs(a).max() < 6e4
        keep.append(numpy_helper.from_array(a.astype(np.float16), t.name + "_half"))
        casts.append(
            helper.make_node(
                "Cast", [t.name + "_half"], [t.name], to=TensorProto.FLOAT, name=t.name + "_cast"
            )
        )
    else:
        keep.append(t)
del g.initializer[:]
g.initializer.extend(keep)
nodes = casts + list(g.node)
del g.node[:]
g.node.extend(nodes)
m.producer_name = ""
m.producer_version = ""
m.doc_string = ""
for n in g.node:
    n.doc_string = ""
onnx.checker.check_model(m)
onnx.save(m, out)
import onnxruntime as ort

b = open(out, "rb").read()
s = ort.InferenceSession(out, providers=["CPUExecutionProvider"])
for h, w in ((320, 448), (512, 384)):
    x = torch.rand(1, 3, h, w)
    with torch.no_grad():
        r = net(x).numpy()
    y = s.run(None, {"image": x.numpy()})[0]
    print(y.shape, "max diff", abs(y - r).max())
print(len(b), hashlib.sha256(b).hexdigest())
