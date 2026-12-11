import * as THREE from 'three';
import { RAPIER, GROUP_STATIC, type Physics } from '../physics/physics';
import type { Materials } from './materials';
import type { SignAtlas } from './signs';
import type { SurfaceId } from '../physics/surfaces';

/**
 * Pista de testes compacta (dentro do mapa atual, faixa oeste plana): reta de aceleração/frenagem,
 * slalom com cones derrubáveis, lombadas, rampa para pequenos saltos, círculo de derrapagem e vagas.
 * Também adiciona lombadas em ruas locais da cidade.
 */
export const TRACK = { x0: -220, x1: -178, z0: -150, z1: 150 };
export const TRACK_SPAWN = { x: -188, z: 140, yaw: Math.PI }; // aponta para o norte (−Z)

/**
 * Zonas de superfície da pista (testes de efeitos de pneu): caixa de grama/terra/cascalho na
 * metade oeste e uma área de asfalto molhado (inclui o círculo de derrapagem) no extremo sul.
 */
export const TRACK_ZONES: { id: SurfaceId; x0: number; x1: number; z0: number; z1: number }[] = [
  { id: 'grass', x0: -220, x1: -199, z0: -82, z1: -72 },
  { id: 'dirt', x0: -220, x1: -199, z0: -92, z1: -82 },
  { id: 'gravel', x0: -220, x1: -199, z0: -102, z1: -92 },
  { id: 'wet', x0: -220, x1: -178, z0: -150, z1: -105 },
];

/** Superfície dentro da pista de testes (null = fora da pista). */
export function trackSurfaceAt(x: number, z: number): SurfaceId | null {
  const T = TRACK;
  if (x < T.x0 || x > T.x1 || z < T.z0 || z > T.z1) return null;
  for (const zn of TRACK_ZONES) if (x >= zn.x0 && x <= zn.x1 && z >= zn.z0 && z <= zn.z1) return zn.id;
  return 'asphalt';
}

export interface Cone { body: RAPIER.RigidBody; mesh: THREE.Object3D }

function stripes(colors: [string, string], n = 8) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 32;
  const g = c.getContext('2d')!;
  for (let i = 0; i < n; i++) { g.fillStyle = colors[i % 2]; g.fillRect((i * 256) / n, 0, 256 / n, 32); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

/** Lombada (≈8 cm de altura, 1,5 m de largura): cilindro deitado, quase todo enterrado. */
function speedBump(group: THREE.Group, physics: Physics, cx: number, cz: number, alongX: boolean, length: number, y0: number, mat: THREE.Material) {
  const R = 3.6, sink = R - 0.08;
  const rot = alongX ? new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2) : new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  const d = RAPIER.ColliderDesc.cylinder(length / 2, R).setTranslation(cx, y0 - sink, cz).setRotation({ x: rot.x, y: rot.y, z: rot.z, w: rot.w }).setCollisionGroups(GROUP_STATIC).setFriction(0.8);
  const c = physics.world.createCollider(d, physics.ground);
  physics.surfaceOf.set(c.handle, 'asphalt');
  // só a fatia visível acima do solo (±0,21 rad em torno do topo)
  const center = alongX ? Math.PI / 2 : Math.PI;
  const g = new THREE.CylinderGeometry(R, R, length, 48, 1, false, center - 0.21, 0.42);
  const m = new THREE.Mesh(g, mat);
  m.quaternion.copy(rot);
  m.position.set(cx, y0 - sink, cz);
  m.receiveShadow = true;
  group.add(m);
}

export function buildTestTrack(physics: Physics, mats: Materials, atlas: SignAtlas) {
  const group = new THREE.Group();
  group.name = 'pista-de-testes';
  const T = TRACK;
  const w = T.x1 - T.x0, d = T.z1 - T.z0;
  const cx = (T.x0 + T.x1) / 2, cz = (T.z0 + T.z1) / 2;

  // piso de asfalto
  const pad = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mats.asphalt);
  pad.rotation.x = -Math.PI / 2;
  pad.position.set(cx, 0.001, cz);
  const uv = pad.geometry.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w, uv.getY(i) * d);
  pad.receiveShadow = true;
  group.add(pad);
  physics.box(cx, -0.5, cz, w / 2, 0.5, d / 2, 0, 'map'); // superfície por posição (trackSurfaceAt)

  // zonas: grama, terra, cascalho e asfalto molhado (visual coerente com a física)
  const wetMat = mats.asphalt.clone();
  wetMat.color.multiplyScalar(0.55);
  wetMat.roughness = 0.22;
  wetMat.envMapIntensity = 1.3;
  const puddleMat = new THREE.MeshStandardMaterial({ color: 0x1a1d21, roughness: 0.03, metalness: 0.0, envMapIntensity: 1.6, transparent: true, opacity: 0.85 });
  for (const zn of TRACK_ZONES) {
    const zw = zn.x1 - zn.x0, zd = zn.z1 - zn.z0;
    const m = zn.id === 'wet' ? wetMat : zn.id === 'grass' ? mats.grass : zn.id === 'dirt' ? mats.dirt : mats.gravel;
    const p = new THREE.Mesh(new THREE.PlaneGeometry(zw, zd), m);
    p.rotation.x = -Math.PI / 2;
    p.position.set((zn.x0 + zn.x1) / 2, 0.005, (zn.z0 + zn.z1) / 2);
    const u = p.geometry.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < u.count; i++) u.setXY(i, u.getX(i) * zw, u.getY(i) * zd);
    p.receiveShadow = true;
    group.add(p);
  }
  // poças (só visual; a aderência da zona molhada inteira já é reduzida)
  const puddles: [number, number, number, number][] = [[-185, -112, 3.2, 1.6], [-193, -128, 2.4, 1.2], [-210, -138, 3.6, 1.8], [-203, -110, 2.0, 1.0], [-186, -142, 2.8, 1.3]];
  for (const [px, pz, rx, rz] of puddles) {
    const pd = new THREE.Mesh(new THREE.CircleGeometry(1, 40), puddleMat);
    pd.rotation.x = -Math.PI / 2;
    pd.scale.set(rx, rz, 1);
    pd.position.set(px, 0.008, pz);
    group.add(pd);
  }

  // pintura: bordas, linha de largada, marcas de frenagem a cada 10 m, círculo de derrapagem, vagas
  const white = mats.markingWhite, yellow = mats.markingYellow;
  const line = (x: number, z: number, lw: number, ld: number, m = white) => {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(lw, ld), m);
    p.rotation.x = -Math.PI / 2;
    p.position.set(x, 0.012, z);
    group.add(p);
  };
  line(T.x0 + 0.4, cz, 0.15, d - 2);
  line(T.x1 - 0.4, cz, 0.15, d - 2);
  line(-199, cz, 0.12, d - 2, yellow);
  line(-188, 128, 18, 0.5); // largada (reta à direita, sentido norte)
  for (let k = 1; k <= 10; k++) line(-180.5, 128 - k * 10, 1.2, 0.2, yellow); // marcas de 10 m
  const ring = new THREE.Mesh(new THREE.RingGeometry(14.85, 15.15, 96), white);
  ring.rotation.x = -Math.PI / 2;
  ring.position.set(-199, 0.012, -120);
  group.add(ring);
  for (let k = 0; k < 6; k++) { line(-218 + k * 3, 140, 0.12, 5); }

  // lombadas na faixa da direita
  const bumpMat = new THREE.MeshStandardMaterial({ map: stripes(['#f2c014', '#1b1b1b'], 10), roughness: 0.7 });
  for (const z of [70, 45, 20]) speedBump(group, physics, -188, z, true, 18, 0, bumpMat);

  // rampa (1,1 m) para pequenos saltos
  {
    const rx = -188, rz = -20, len = 9, hw = 2.2, h = 1.1;
    const pts = [
      [rx - hw, 0, rz], [rx + hw, 0, rz], [rx - hw, 0, rz - len], [rx + hw, 0, rz - len],
      [rx - hw, h, rz - len], [rx + hw, h, rz - len],
    ];
    const c = physics.world.createCollider(RAPIER.ColliderDesc.convexHull(new Float32Array(pts.flat()))!.setCollisionGroups(GROUP_STATIC).setFriction(0.9), physics.ground);
    physics.surfaceOf.set(c.handle, 'concrete');
    const g = new THREE.BufferGeometry();
    const P = (i: number) => pts[i];
    const tris = [[0, 1, 5], [0, 5, 4], [2, 3, 5], [2, 5, 4], [0, 4, 2], [1, 3, 5]];
    const pos: number[] = [];
    for (const t of tris) for (const i of t) pos.push(...P(i));
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xb9b6ae, roughness: 0.85, side: THREE.DoubleSide }));
    m.castShadow = m.receiveShadow = true;
    group.add(m);
  }

  // cones derrubáveis: slalom (faixa da esquerda) e hairpin
  const cones: Cone[] = [];
  const coneGeo = new THREE.ConeGeometry(0.18, 0.7, 14);
  coneGeo.translate(0, 0.35, 0);
  const coneMat = new THREE.MeshStandardMaterial({ map: stripes(['#ff5a1f', '#f4f4f4'], 6), roughness: 0.6 });
  const addCone = (x: number, z: number) => {
    const body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, 0.36, z).setLinearDamping(0.4).setAngularDamping(0.6).setCanSleep(true));
    physics.world.createCollider(RAPIER.ColliderDesc.cone(0.35, 0.18).setDensity(60).setFriction(0.7), body);
    body.sleep();
    const mesh = new THREE.Mesh(coneGeo, coneMat);
    mesh.castShadow = true;
    mesh.position.set(x, 0, z);
    group.add(mesh);
    cones.push({ body, mesh });
  };
  for (let k = 0; k < 7; k++) addCone(-210, 110 - k * 15);
  for (let k = 0; k <= 12; k++) { const a = (k / 12) * Math.PI; addCone(-199 + Math.cos(a) * 9, -60 - Math.sin(a) * 9); }

  // placa de entrada
  const r = atlas.board('pista', ['PISTA DE TESTES', 'PRO DRIVE'], '#0a0f1a', '#2f8bff', 768, 192, 'bold 64px Helvetica, Arial, sans-serif');
  const signMat = new THREE.MeshStandardMaterial({ map: atlas.texture, roughness: 0.5 });
  const sg = new THREE.PlaneGeometry(4.5, 4.5 / r.aspect);
  const suv = sg.attributes.uv as THREE.BufferAttribute;
  suv.setXY(0, r.u0, r.v1); suv.setXY(1, r.u1, r.v1); suv.setXY(2, r.u0, r.v0); suv.setXY(3, r.u1, r.v0);
  const sign = new THREE.Mesh(sg, signMat);
  sign.position.set(-176, 3.2, 120);
  sign.rotation.y = Math.PI / 2;
  group.add(sign);

  const syncCones = () => {
    for (const c of cones) {
      if (c.body.isSleeping()) continue;
      const t = c.body.translation(), q = c.body.rotation();
      c.mesh.position.set(t.x, t.y - 0.35, t.z);
      c.mesh.quaternion.set(q.x, q.y, q.z, q.w);
    }
  };
  return { group, cones, syncCones, bumpMat };
}

/** Lombadas em ruas locais (meio de quadra). */
export function cityBumps(group: THREE.Group, physics: Physics, mat: THREE.Material) {
  speedBump(group, physics, -120, -80, false, 10, 0, mat); // R. dos Ipês
  speedBump(group, physics, -120, 80, false, 10, 0, mat); // R. das Bromélias
  speedBump(group, physics, -160, -40, true, 10, 0, mat); // R. Pedra Branca
  speedBump(group, physics, 120, 160, false, 10, 0, mat); // R. Lagoa Azul
}
