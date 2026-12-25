"""Join the two networks and export them to ONNX with half-precision weights. export.py large.pt small.pt out.onnx"""

import sys
import hashlib
import numpy as np
import torch
import onnx
import warnings
from onnx import numpy_helper, helper, TensorProto

from net import HEIGHT, WIDTH, Both

warnings.filterwarnings("ignore")
net = Both()
net.large.load_state_dict(torch.load(sys.argv[1], weights_only=True))
net.small.load_state_dict(torch.load(sys.argv[2], weights_only=True))
net.eval()
x = torch.rand(2, 3, HEIGHT, WIDTH)
out = sys.argv[3]
torch.onnx.export(
    net,
    x,
    out,
    opset_version=17,
    input_names=["people"],
    output_names=["looks"],
    dynamic_axes={"people": {0: "count"}, "looks": {0: "count"}},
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
for count in (1, 13):
    x = torch.rand(count, 3, HEIGHT, WIDTH)
    with torch.no_grad():
        r = net(x).numpy()
    y = s.run(None, {"people": x.numpy()})[0]
    print(y.shape, "max diff", abs(y - r).max())
print(len(b), hashlib.sha256(b).hexdigest())
