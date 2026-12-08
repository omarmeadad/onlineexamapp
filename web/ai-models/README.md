# On-device AI models (browser)

| File | Model | Used for | Licence |
|---|---|---|---|
| `yolov8n.onnx` | Ultralytics YOLOv8n, COCO-trained, exported to ONNX (input `images` 1×3×640×640, output `output0` 1×84×8400) | Gadget detection on the student's camera: phone, tablet, laptop, second screen | AGPL-3.0 (Ultralytics) |

The face models (BlazeFace, FaceMesh) come from `@vladmandic/human` in `node_modules`.

`npm run models` (run automatically before `dev` and `build`) copies the models and the
onnxruntime-web WebAssembly files into `public/`, so they are served from the app's own origin.

sha256(yolov8n.onnx) = 505648ada344cd9f3f31e51d49c489c070819bc96cc758258a8fd51488e00579
To re-create it from the official weights: `pip install ultralytics && yolo export model=yolov8n.pt format=onnx opset=12`.
