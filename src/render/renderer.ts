import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { QualityPreset } from '../core/config';

const GradeShader = {
  uniforms: { tDiffuse: { value: null }, saturation: { value: 1.08 }, contrast: { value: 1.05 }, warmth: { value: 0.025 }, vignette: { value: 0.22 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float saturation; uniform float contrast; uniform float warmth; uniform float vignette; varying vec2 vUv;
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      c.rgb = mix(vec3(l), c.rgb, saturation);
      c.rgb = (c.rgb - 0.18) * contrast + 0.18;
      c.rgb *= vec3(1.0 + warmth, 1.0, 1.0 - warmth);
      vec2 d = vUv - 0.5;
      c.rgb *= 1.0 - vignette * dot(d, d) * 1.6;
      gl_FragColor = c;
    }`,
};

/** Renderer WebGL2: tone mapping ACES, sombras suaves que seguem o jogador, HDRI, neblina, color grading e resolução dinâmica. */
export class Renderer {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  private composer: EffectComposer | null = null;
  private camera!: THREE.Camera;
  private sunDir = new THREE.Vector3(-0.45, 0.78, 0.42).normalize();
  pixelRatio = 1;
  private preset!: QualityPreset;
  private dynAcc = 0;

  constructor(container: HTMLElement, preset: QualityPreset) {
    this.renderer = new THREE.WebGLRenderer({ antialias: !preset.post, powerPreference: 'high-performance', stencil: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.info.autoReset = false;
    container.appendChild(this.renderer.domElement);
    this.scene.fog = new THREE.Fog(0xc4d3e0, 140, 700);
    this.scene.background = new THREE.Color(0xa9c3dc);
    this.hemi = new THREE.HemisphereLight(0xcfe3ff, 0x5b5345, 0.9);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff3e2, 3.0);
    this.sun.shadow.bias = -0.0003;
    this.sun.shadow.normalBias = 0.035;
    const s = this.sun.shadow.camera as THREE.OrthographicCamera;
    s.left = -75; s.right = 75; s.top = 75; s.bottom = -75; s.near = 1; s.far = 400;
    this.scene.add(this.sun, this.sun.target);
    this.applyQuality(preset);
  }

  get canvas() { return this.renderer.domElement; }

  setCamera(cam: THREE.Camera) {
    this.camera = cam;
    this.rebuildComposer();
  }

  setEnvironment(hdri: THREE.DataTexture | null) {
    if (!hdri) return; // mantém hemisfério + céu sólido (fallback identificado)
    const pm = new THREE.PMREMGenerator(this.renderer);
    const env = pm.fromEquirectangular(hdri).texture;
    pm.dispose();
    this.scene.environment = env;
    this.scene.background = hdri;
    this.scene.backgroundIntensity = 1.0;
    this.scene.environmentIntensity = 0.85;
    this.hemi.intensity = 0.25;
  }

  applyQuality(p: QualityPreset) {
    this.preset = p;
    this.pixelRatio = Math.min(window.devicePixelRatio, p.pixelRatioMax);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.shadowMap.enabled = p.shadows;
    this.sun.castShadow = p.shadows;
    if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); (this.sun.shadow as { map: unknown }).map = null; }
    this.sun.shadow.mapSize.set(p.shadowMapSize, p.shadowMapSize);
    (this.scene.fog as THREE.Fog).far = p.farClip * 0.8;
    this.scene.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (m) m.needsUpdate = true; });
    if (this.camera) this.rebuildComposer();
    this.resize();
  }

  private rebuildComposer() {
    this.composer?.dispose();
    this.composer = null;
    if (!this.preset.post || !this.camera) return;
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.composer.addPass(new ShaderPass(GradeShader));
    this.composer.addPass(new OutputPass());
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.composer?.setPixelRatio(this.pixelRatio);
    this.composer?.setSize(w, h);
    const cam = this.camera as THREE.PerspectiveCamera | undefined;
    if (cam?.isPerspectiveCamera) { cam.aspect = w / h; cam.updateProjectionMatrix(); }
  }

  /** Sombras centradas no jogador, com passo de texel fixo (evita cintilação). */
  followShadow(target: THREE.Vector3) {
    const texel = 150 / this.sun.shadow.mapSize.x;
    const cx = Math.round(target.x / texel) * texel;
    const cz = Math.round(target.z / texel) * texel;
    this.sun.target.position.set(cx, 0, cz);
    this.sun.position.set(cx, 0, cz).addScaledVector(this.sunDir, 180);
  }

  /** Resolução dinâmica: ajusta o pixel ratio conforme o tempo de quadro medido. */
  dynamicResolution(frameMs: number, enabled: boolean, dt: number) {
    if (!enabled) return;
    this.dynAcc += dt;
    if (this.dynAcc < 1.0) return;
    this.dynAcc = 0;
    const max = Math.min(window.devicePixelRatio, this.preset.pixelRatioMax);
    let pr = this.pixelRatio;
    if (frameMs > 19) pr -= 0.1;
    else if (frameMs < 14.5) pr += 0.05;
    pr = THREE.MathUtils.clamp(pr, this.preset.pixelRatioMin, max);
    if (Math.abs(pr - this.pixelRatio) > 0.01) {
      this.pixelRatio = pr;
      this.renderer.setPixelRatio(pr);
      this.resize();
    }
  }

  render() {
    this.renderer.info.reset();
    if (this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  info() {
    const i = this.renderer.info;
    return { calls: i.render.calls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs?.length ?? 0 };
  }
}
