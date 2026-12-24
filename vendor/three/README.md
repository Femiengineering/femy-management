`three-models.min.mjs` is three.js 0.188.0 with only the parts `proj-map.js` uses, bundled with esbuild
(`npx esbuild entry.js --bundle --minify --format=esm --legal-comments=inline`) from:

```js
export { Scene, Camera, Matrix4, Vector3, Box3, Group, Mesh, WebGLRenderer, AmbientLight, HemisphereLight, DirectionalLight, MeshStandardMaterial, DoubleSide, PlaneGeometry, MeshBasicMaterial, Texture, Plane, SRGBColorSpace, AlwaysDepth, Raycaster, ShadowMaterial, PCFShadowMap, NeutralToneMapping, PMREMGenerator, WebGLRenderTarget, OrthographicCamera, DataTexture, SphereGeometry, ShaderMaterial, BackSide, Vector4, LinearFilter } from 'three';
export { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
export { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
export { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
export { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
export { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
export { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
export { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
```

`draco/` is copied from `three/examples/jsm/libs/draco/gltf`.
