import * as THREE from 'three';

// ===== 类型定义 =====
type ImpactPhase =
  | 'deep_space'    // 阶段1: 深空接近
  | 'atmosphere'    // 阶段2: 大气层进入
  | 'impact'        // 阶段3: 触地瞬间
  | 'explosion'     // 阶段4: 巨型爆炸+蘑菇云
  | 'aftermath'     // 阶段5: 全球尘幕
  | 'done';

interface TrailParticle {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  life: number;
  maxLife: number;
  layer: 'inner' | 'mid' | 'outer'; // 三层尾迹
}

interface DebrisFragment {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  trail: THREE.Mesh[];
  life: number;
}

interface ExplosionParticle {
  mesh: THREE.Mesh | THREE.Sprite;
  velocity: THREE.Vector3;
  life: number;
  maxLife: number;
  type: 'fireball' | 'lava' | 'smoke';
}

interface AsteroidImpact {
  phase: ImpactPhase;
  timer: number;
  earthMesh: THREE.Mesh;
  // 小行星本体
  asteroidGroup: THREE.Group;
  asteroidRockMesh: THREE.Mesh;
  rotationAxis: THREE.Vector3;
  // 阶段2: 大气层
  shockShell: THREE.Mesh | null;
  trailParticles: TrailParticle[];
  debrisFragments: DebrisFragment[];
  headLight: THREE.PointLight | null;
  debrisTimer: number;
  // 阶段3: 触地
  shockwaveRing: THREE.Mesh | null;
  impactFlash: THREE.PointLight | null;
  ejectaParticles: ExplosionParticle[];
  // 阶段4: 爆炸
  fireball: THREE.Mesh | null;
  lavaParticles: ExplosionParticle[];
  smokeParticles: ExplosionParticle[];
  shockwave2: THREE.Mesh | null;
  // 阶段5: 尘幕
  dustShell: THREE.Mesh | null;
  originalAmbientIntensity: number;
  ambientLight: THREE.AmbientLight | null;
  // 物理
  localPos: THREE.Vector3;
  velocity: THREE.Vector3;
  impactPoint: THREE.Vector3;
  speed: number;
}

// ===== 常量 =====
const EARTH_RADIUS = 10;
const ATMOSPHERE_TOP = 12; // 1.2x半径
const MAX_PARTICLES = 300;

// ===== 相机震动系统 =====
interface CameraShakeState {
  intensity: number;   // 当前强度
  decay: number;       // 衰减速率
  maxOffset: number;   // 最大偏移量
  frequency: number;   // 振动频率
  timer: number;
}
const shakeState: CameraShakeState = {
  intensity: 0,
  decay: 3.0,
  maxOffset: 0.5,
  frequency: 30,
  timer: 0,
};

/** 触发相机震动 */
function triggerShake(intensity: number, decay: number = 3.0) {
  shakeState.intensity = Math.max(shakeState.intensity, intensity);
  shakeState.decay = decay;
  shakeState.timer = 0;
}

/** 获取当前帧的相机震动偏移 (在main.ts中调用) */
export function getCameraShakeOffset(delta: number): THREE.Vector3 {
  if (shakeState.intensity <= 0.001) {
    shakeState.intensity = 0;
    return new THREE.Vector3();
  }

  shakeState.timer += delta;
  const t = shakeState.timer * shakeState.frequency;

  // 衰减
  shakeState.intensity *= Math.max(0, 1 - shakeState.decay * delta);

  // 用多频率正弦叠加产生不规则震动
  const offset = new THREE.Vector3(
    (Math.sin(t * 1.1) + Math.sin(t * 2.3) * 0.5) * shakeState.intensity * shakeState.maxOffset,
    (Math.cos(t * 0.9) + Math.cos(t * 1.7) * 0.6) * shakeState.intensity * shakeState.maxOffset,
    (Math.sin(t * 0.7) * 0.3) * shakeState.intensity * shakeState.maxOffset
  );
  return offset;
}

// ===== 程序化纹理生成 =====
function createGlowTexture(): THREE.Texture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
  gradient.addColorStop(0.2, 'rgba(255, 200, 50, 0.8)');
  gradient.addColorStop(0.5, 'rgba(255, 100, 20, 0.4)');
  gradient.addColorStop(1, 'rgba(255, 50, 0, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

function createSmokeTexture(): THREE.Texture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(180, 160, 140, 0.7)');
  gradient.addColorStop(0.4, 'rgba(100, 90, 80, 0.4)');
  gradient.addColorStop(0.7, 'rgba(60, 55, 50, 0.15)');
  gradient.addColorStop(1, 'rgba(40, 35, 30, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

// 预生成共享纹理 (延迟初始化)
let _glowTex: THREE.Texture | null = null;
let _smokeTex: THREE.Texture | null = null;
function getGlowTexture(): THREE.Texture {
  if (!_glowTex) _glowTex = createGlowTexture();
  return _glowTex;
}
function getSmokeTexture(): THREE.Texture {
  if (!_smokeTex) _smokeTex = createSmokeTexture();
  return _smokeTex;
}

// ===== 活跃的撞击实例 =====
const activeImpacts: AsteroidImpact[] = [];

// ===== 共享几何体 (复用) =====
const sharedSphereGeom = new THREE.SphereGeometry(1, 6, 6);

// ===== 工具函数 =====
function createIrregularRock(radius: number): THREE.Mesh {
  const geom = new THREE.IcosahedronGeometry(radius, 1);
  // 顶点扰动 → 不规则岩石
  const pos = geom.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const len = Math.sqrt(x * x + y * y + z * z);
    const distort = 1 + (Math.random() - 0.5) * 0.4; // ±20% 扰动
    pos.setXYZ(i, x / len * radius * distort, y / len * radius * distort, z / len * radius * distort);
  }
  geom.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    color: 0x8b7355,
    roughness: 0.9,
    metalness: 0.1,
    flatShading: true,
  });
  return new THREE.Mesh(geom, mat);
}

function getTotalParticleCount(): number {
  let count = 0;
  for (const impact of activeImpacts) {
    count += impact.trailParticles.length;
    count += impact.ejectaParticles.length;
    count += impact.lavaParticles.length;
    count += impact.smokeParticles.length;
    impact.debrisFragments.forEach(d => { count += d.trail.length + 1; });
  }
  return count;
}

// ===== 生成撞击事件 =====
export function spawnAsteroidImpact(earthMesh: THREE.Mesh, ambientLight?: THREE.AmbientLight) {
  // 随机撞击方向
  const impactDir = new THREE.Vector3(
    (Math.random() - 0.5) * 2,
    0.2 + Math.random() * 0.6,
    (Math.random() - 0.5) * 2
  ).normalize();

  // 撞击点 (地球表面)
  const impactPoint = impactDir.clone().multiplyScalar(EARTH_RADIUS);

  // 起始位置 (3.5x 半径 = 35单位, 更近)
  const startPos = impactDir.clone().multiplyScalar(EARTH_RADIUS * 3.5);

  // 初始速度 (朝向地心，慢速启动)
  const toCenter = impactDir.clone().negate();
  const initialSpeed = 12; // 初始速度加快
  const velocity = toCenter.multiplyScalar(initialSpeed);

  // 创建小行星容器
  const asteroidGroup = new THREE.Group();
  asteroidGroup.position.copy(startPos);
  earthMesh.add(asteroidGroup);

  // 不规则岩石
  const rockMesh = createIrregularRock(0.8);
  asteroidGroup.add(rockMesh);

  // 随机自转轴
  const rotationAxis = new THREE.Vector3(
    Math.random() - 0.5,
    Math.random() - 0.5,
    Math.random() - 0.5
  ).normalize();

  const impact: AsteroidImpact = {
    phase: 'deep_space',
    timer: 0,
    earthMesh,
    asteroidGroup,
    asteroidRockMesh: rockMesh,
    rotationAxis,
    // 阶段2
    shockShell: null,
    trailParticles: [],
    debrisFragments: [],
    headLight: null,
    debrisTimer: 0,
    // 阶段3
    shockwaveRing: null,
    impactFlash: null,
    ejectaParticles: [],
    // 阶段4
    fireball: null,
    lavaParticles: [],
    smokeParticles: [],
    shockwave2: null,
    // 阶段5
    dustShell: null,
    originalAmbientIntensity: ambientLight ? ambientLight.intensity : 0.3,
    ambientLight: ambientLight || null,
    // 物理
    localPos: startPos.clone(),
    velocity,
    impactPoint,
    speed: initialSpeed,
  };

  activeImpacts.push(impact);
}

// ===== 阶段1: 深空接近 =====
function updateDeepSpace(impact: AsteroidImpact, delta: number) {
  impact.timer += delta;

  // 匀加速 (模拟引力加速)
  impact.speed += 20 * delta; // 加速度加快
  const dir = impact.impactPoint.clone().sub(impact.localPos).normalize();
  impact.velocity.copy(dir.multiplyScalar(impact.speed));

  // 移动
  const move = impact.velocity.clone().multiplyScalar(delta);
  impact.localPos.add(move);
  impact.asteroidGroup.position.copy(impact.localPos);

  // 自转
  impact.asteroidRockMesh.rotateOnAxis(impact.rotationAxis, 0.8 * delta);

  // 过渡: 到达大气层顶部
  const dist = impact.localPos.length();
  if (dist <= ATMOSPHERE_TOP) {
    enterAtmosphere(impact);
  }
}

// ===== 进入阶段2 =====
function enterAtmosphere(impact: AsteroidImpact) {
  impact.phase = 'atmosphere';
  impact.timer = 0;

  // 创建激波壳 (蓝白色半透明球)
  const shellGeom = new THREE.SphereGeometry(1.5, 12, 12);
  const shellMat = new THREE.MeshBasicMaterial({
    color: 0xaaddff,
    transparent: true,
    opacity: 0.3,
    depthTest: false,
    side: THREE.FrontSide,
  });
  const shockShell = new THREE.Mesh(shellGeom, shellMat);
  shockShell.renderOrder = 990;
  impact.asteroidGroup.add(shockShell);
  impact.shockShell = shockShell;

  // 头部点光源
  const headLight = new THREE.PointLight(0xaaccff, 2, 40);
  impact.asteroidGroup.add(headLight);
  impact.headLight = headLight;
}

// ===== 阶段2: 大气层进入 =====
function updateAtmosphere(impact: AsteroidImpact, delta: number) {
  impact.timer += delta;

  // 继续加速
  impact.speed += 25 * delta;
  const dir = impact.impactPoint.clone().sub(impact.localPos).normalize();
  impact.velocity.copy(dir.multiplyScalar(impact.speed));

  const move = impact.velocity.clone().multiplyScalar(delta);
  impact.localPos.add(move);
  impact.asteroidGroup.position.copy(impact.localPos);

  // 自转加速 (大气摩擦扰动)
  impact.asteroidRockMesh.rotateOnAxis(impact.rotationAxis, 2.0 * delta);

  // 深度因子 (0=大气层顶, 1=地表)
  const dist = impact.localPos.length();
  const depth = 1 - (dist - EARTH_RADIUS) / (ATMOSPHERE_TOP - EARTH_RADIUS);
  const clampedDepth = Math.max(0, Math.min(1, depth));

  // 激波壳变亮
  if (impact.shockShell) {
    const mat = impact.shockShell.material as THREE.MeshBasicMaterial;
    mat.opacity = 0.3 + clampedDepth * 0.5;
    // 颜色从蓝白渐变到白
    mat.color.setHSL(0.6 - clampedDepth * 0.1, 0.3, 0.7 + clampedDepth * 0.3);
  }

  // 头部光源增强
  if (impact.headLight) {
    impact.headLight.intensity = 2 + clampedDepth * 13;
    impact.headLight.color.setHSL(0.1, 0.8, 0.6);
  }

  // 生成三层尾迹粒子
  if (getTotalParticleCount() < MAX_PARTICLES) {
    spawnTrailParticles(impact, clampedDepth);
  }

  // 次级碎片
  impact.debrisTimer += delta;
  if (impact.debrisTimer >= 0.3 && getTotalParticleCount() < MAX_PARTICLES - 10) {
    impact.debrisTimer = 0;
    spawnDebris(impact);
  }

  // 更新尾迹粒子
  updateTrailParticles(impact, delta);
  updateDebris(impact, delta);

  // 过渡: 到达地表
  if (dist <= EARTH_RADIUS + 0.2) {
    enterImpact(impact);
  }
}

function spawnTrailParticles(impact: AsteroidImpact, depth: number) {
  const flyDir = impact.velocity.clone().normalize();
  const pos = impact.localPos.clone();

  // 内层: 白炽蒸汽 (每帧2个)
  for (let i = 0; i < 2; i++) {
    const offset = new THREE.Vector3(
      (Math.random() - 0.5) * 0.5,
      (Math.random() - 0.5) * 0.5,
      (Math.random() - 0.5) * 0.5
    );
    const pMesh = new THREE.Mesh(
      sharedSphereGeom,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color().setHSL(0.12, 0.2, 0.9 + Math.random() * 0.1),
        transparent: true, opacity: 0.9, depthTest: false,
      })
    );
    pMesh.scale.setScalar(0.1 + Math.random() * 0.1);
    pMesh.position.copy(pos).add(offset);
    pMesh.renderOrder = 995;
    impact.earthMesh.add(pMesh);

    impact.trailParticles.push({
      mesh: pMesh,
      velocity: flyDir.clone().negate().multiplyScalar(2 + Math.random() * 3).add(offset),
      life: 1.0,
      maxLife: 0.3 + Math.random() * 0.1,
      layer: 'inner',
    });
  }

  // 中层: 橙黄熔岩碎屑 (每帧1-2个, 根据深度)
  const midCount = Math.floor(1 + depth);
  for (let i = 0; i < midCount; i++) {
    const lateralOffset = new THREE.Vector3(
      (Math.random() - 0.5) * 2,
      (Math.random() - 0.5) * 2,
      (Math.random() - 0.5) * 2
    );
    const pMesh = new THREE.Mesh(
      sharedSphereGeom,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color().setHSL(0.07 + Math.random() * 0.05, 1, 0.4 + Math.random() * 0.2),
        transparent: true, opacity: 0.8, depthTest: false,
      })
    );
    pMesh.scale.setScalar(0.12 + Math.random() * 0.15);
    pMesh.position.copy(pos);
    pMesh.renderOrder = 994;
    impact.earthMesh.add(pMesh);

    impact.trailParticles.push({
      mesh: pMesh,
      velocity: flyDir.clone().negate().multiplyScalar(3 + Math.random() * 4).add(lateralOffset),
      life: 1.0,
      maxLife: 0.6 + Math.random() * 0.3,
      layer: 'mid',
    });
  }

  // 外层: 蓝紫电离等离子 (每3帧1个)
  if (Math.random() < 0.35) {
    const pMesh = new THREE.Mesh(
      sharedSphereGeom,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color().setHSL(0.7 + Math.random() * 0.1, 0.6, 0.5 + Math.random() * 0.2),
        transparent: true, opacity: 0.15, depthTest: false,
      })
    );
    pMesh.scale.setScalar(0.4 + Math.random() * 0.5);
    pMesh.position.copy(pos);
    pMesh.renderOrder = 993;
    impact.earthMesh.add(pMesh);

    const spread = new THREE.Vector3(
      (Math.random() - 0.5) * 3,
      (Math.random() - 0.5) * 3,
      (Math.random() - 0.5) * 3
    );
    impact.trailParticles.push({
      mesh: pMesh,
      velocity: flyDir.clone().negate().multiplyScalar(1).add(spread),
      life: 1.0,
      maxLife: 1.5 + Math.random() * 0.5,
      layer: 'outer',
    });
  }
}

function spawnDebris(impact: AsteroidImpact) {
  const count = 2 + Math.floor(Math.random() * 3);
  for (let i = 0; i < count; i++) {
    const debrisGeom = new THREE.IcosahedronGeometry(0.05 + Math.random() * 0.1, 0);
    const debrisMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color().setHSL(0.07, 0.8, 0.3 + Math.random() * 0.3),
    });
    const debrisMesh = new THREE.Mesh(debrisGeom, debrisMat);
    debrisMesh.position.copy(impact.localPos);
    impact.earthMesh.add(debrisMesh);

    // 随机侧向弹射
    const lateralVel = new THREE.Vector3(
      (Math.random() - 0.5) * 6,
      (Math.random() - 0.5) * 6,
      (Math.random() - 0.5) * 6
    );

    impact.debrisFragments.push({
      mesh: debrisMesh,
      velocity: lateralVel,
      trail: [],
      life: 0.8 + Math.random() * 0.4,
    });
  }
}

function updateTrailParticles(impact: AsteroidImpact, delta: number) {
  for (let i = impact.trailParticles.length - 1; i >= 0; i--) {
    const p = impact.trailParticles[i];
    p.life -= delta / p.maxLife;

    if (p.life <= 0) {
      impact.earthMesh.remove(p.mesh);
      p.mesh.geometry !== sharedSphereGeom && p.mesh.geometry.dispose();
      (p.mesh.material as THREE.Material).dispose();
      impact.trailParticles.splice(i, 1);
      continue;
    }

    // 移动
    p.mesh.position.add(p.velocity.clone().multiplyScalar(delta));
    p.velocity.multiplyScalar(0.96); // 空气阻力

    // 透明衰减
    const mat = p.mesh.material as THREE.MeshBasicMaterial;
    mat.opacity = p.life * (p.layer === 'outer' ? 0.15 : p.layer === 'mid' ? 0.7 : 0.9);

    // 缩放衰减
    const baseScale = p.layer === 'outer' ? 0.4 : p.layer === 'mid' ? 0.12 : 0.1;
    p.mesh.scale.setScalar(baseScale * (0.5 + p.life * 0.5));
  }
}

function updateDebris(impact: AsteroidImpact, delta: number) {
  for (let i = impact.debrisFragments.length - 1; i >= 0; i--) {
    const d = impact.debrisFragments[i];
    d.life -= delta;

    if (d.life <= 0) {
      impact.earthMesh.remove(d.mesh);
      d.trail.forEach(t => { impact.earthMesh.remove(t); t.geometry.dispose(); });
      impact.debrisFragments.splice(i, 1);
      continue;
    }

    // 移动碎片
    d.mesh.position.add(d.velocity.clone().multiplyScalar(delta));
    d.velocity.multiplyScalar(0.98);

    // 碎片小尾迹
    if (Math.random() < 0.5 && d.trail.length < 5) {
      const tMesh = new THREE.Mesh(
        sharedSphereGeom,
        new THREE.MeshBasicMaterial({
          color: 0xff8833, transparent: true, opacity: 0.5, depthTest: false,
        })
      );
      tMesh.scale.setScalar(0.04);
      tMesh.position.copy(d.mesh.position);
      impact.earthMesh.add(tMesh);
      d.trail.push(tMesh);
    }

    // 尾迹衰减
    d.trail.forEach((t, idx) => {
      const mat = t.material as THREE.MeshBasicMaterial;
      mat.opacity -= delta * 1.5;
      if (mat.opacity <= 0) {
        impact.earthMesh.remove(t);
        t.geometry.dispose();
        d.trail.splice(idx, 1);
      }
    });
  }
}

// ===== 进入阶段3 =====
function enterImpact(impact: AsteroidImpact) {
  impact.phase = 'impact';
  impact.timer = 0;

  // 触发第一波相机震动 (撞击瞬间, 强度中等)
  triggerShake(0.6, 4.0);

  // 移除小行星本体和激波壳
  impact.earthMesh.remove(impact.asteroidGroup);

  // 撞击点
  const impactNormal = impact.impactPoint.clone().normalize();

  // === 巨大白色闪光球 (瞬间出现再消失) ===
  const flashGeom = new THREE.SphereGeometry(2, 16, 16);
  const flashMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 1.0, depthTest: false,
  });
  const flashSphere = new THREE.Mesh(flashGeom, flashMat);
  flashSphere.position.copy(impact.impactPoint);
  flashSphere.renderOrder = 1010;
  impact.earthMesh.add(flashSphere);
  (impact as any)._flashSphere = flashSphere;

  // 冲击波用粒子代替环 (30个微粒沿切平面径向飞散)
  const tangent1 = new THREE.Vector3(1, 0, 0).cross(impactNormal).normalize();
  if (tangent1.length() < 0.01) tangent1.set(0, 1, 0).cross(impactNormal).normalize();
  const tangent2 = impactNormal.clone().cross(tangent1).normalize();
  for (let i = 0; i < 30; i++) {
    const angle = (i / 30) * Math.PI * 2;
    const dir = tangent1.clone().multiplyScalar(Math.cos(angle))
      .add(tangent2.clone().multiplyScalar(Math.sin(angle)));
    const pMesh = new THREE.Mesh(
      sharedSphereGeom,
      new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0.8, depthTest: false,
      })
    );
    pMesh.scale.setScalar(0.08 + Math.random() * 0.06);
    pMesh.position.copy(impact.impactPoint);
    pMesh.renderOrder = 1005;
    impact.earthMesh.add(pMesh);

    impact.ejectaParticles.push({
      mesh: pMesh,
      velocity: dir.multiplyScalar(15 + Math.random() * 8),
      life: 1.0,
      maxLife: 0.4 + Math.random() * 0.2,
      type: 'fireball',
    });
  }

  // 强烈点光源
  const flash = new THREE.PointLight(0xffffff, 30, 20);
  flash.position.copy(impact.impactPoint.clone().add(impactNormal.clone().multiplyScalar(1)));
  impact.earthMesh.add(flash);
  impact.impactFlash = flash;

  // === 溅射喷发 (高速细小碎片向四面八方飞射) ===
  for (let i = 0; i < 80; i++) {
    const pMesh = new THREE.Mesh(
      sharedSphereGeom,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color().setHSL(
          0.05 + Math.random() * 0.1,
          1,
          0.5 + Math.random() * 0.5
        ),
        transparent: true, opacity: 1, depthTest: false,
      })
    );
    pMesh.scale.setScalar(0.04 + Math.random() * 0.12);
    pMesh.position.copy(impact.impactPoint);
    pMesh.renderOrder = 999;
    impact.earthMesh.add(pMesh);

    // 高速向外飞溅, 以法线为中心120度锥体
    const spreadAngle = Math.random() * Math.PI * 0.65;
    const theta = Math.random() * Math.PI * 2;
    const dir = new THREE.Vector3(
      Math.sin(spreadAngle) * Math.cos(theta),
      Math.sin(spreadAngle) * Math.sin(theta),
      Math.cos(spreadAngle)
    );
    const quat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 0, 1), impactNormal
    );
    dir.applyQuaternion(quat);
    const speed = 12 + Math.random() * 12;

    impact.ejectaParticles.push({
      mesh: pMesh,
      velocity: dir.multiplyScalar(speed),
      life: 1.0,
      maxLife: 0.6 + Math.random() * 0.6,
      type: 'fireball',
    });
  }
}

// ===== 阶段3: 触地瞬间 =====
function updateImpact(impact: AsteroidImpact, delta: number) {
  impact.timer += delta;

  // 闪光球快速消散 (0.25秒内)
  const flashSphere = (impact as any)._flashSphere as THREE.Mesh | null;
  if (flashSphere) {
    const t = impact.timer;
    const flashScale = 1 + t * 6; // 快速膨胀, 最大约2.5
    flashSphere.scale.setScalar(flashScale);
    const mat = flashSphere.material as THREE.MeshBasicMaterial;
    mat.opacity = Math.max(0, 1.0 - t * 5); // 0.2秒消失
    if (mat.opacity <= 0) {
      impact.earthMesh.remove(flashSphere);
      (impact as any)._flashSphere = null;
    }
  }

  // 闪光衰减
  if (impact.impactFlash) {
    impact.impactFlash.intensity = Math.max(0, 50 * (1 - impact.timer * 3));
  }

  // 溅射粒子 + 冲击波粒子 (统一在 ejectaParticles 中)
  updateExplosionParticles(impact.ejectaParticles, impact.earthMesh, delta, false);

  // 继续清理大气层尾迹
  updateTrailParticles(impact, delta);
  updateDebris(impact, delta);

  // 过渡到爆炸 (0.35秒)
  if (impact.timer >= 0.35) {
    if ((impact as any)._flashSphere) {
      impact.earthMesh.remove((impact as any)._flashSphere);
      (impact as any)._flashSphere = null;
    }
    enterExplosion(impact);
  }
}

// ===== 进入阶段4 =====
function enterExplosion(impact: AsteroidImpact) {
  impact.phase = 'explosion';
  impact.timer = 0;

  // 触发第二波相机震动 (爆炸, 强度大, 衰减慢)
  triggerShake(1.0, 2.0);

  // 清理阶段3冲击波
  if (impact.shockwaveRing) {
    impact.earthMesh.remove(impact.shockwaveRing);
    impact.shockwaveRing = null;
  }
  if (impact.impactFlash) {
    impact.earthMesh.remove(impact.impactFlash);
    impact.impactFlash = null;
  }

  const impactNormal = impact.impactPoint.clone().normalize();

  // === 多层火球 (用AdditiveBlending产生真实发光) ===
  // 内核: 白炽核心 (小而极亮)
  const fbCoreGeom = new THREE.SphereGeometry(0.6, 16, 16);
  const fbCoreMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 1.0,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  const fbCore = new THREE.Mesh(fbCoreGeom, fbCoreMat);
  fbCore.position.copy(impact.impactPoint);
  fbCore.renderOrder = 1003;
  impact.earthMesh.add(fbCore);

  // 中层: 黄橙色发光晕 (AdditiveBlending叠加产生辉光)
  const fbMidGeom = new THREE.SphereGeometry(1.2, 16, 16);
  const fbMidMat = new THREE.MeshBasicMaterial({
    color: 0xffaa22,
    transparent: true,
    opacity: 0.7,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  const fbMid = new THREE.Mesh(fbMidGeom, fbMidMat);
  fbMid.position.copy(impact.impactPoint);
  fbMid.renderOrder = 1002;
  impact.earthMesh.add(fbMid);

  // 外层: 红色扩散晕
  const fbOuterGeom = new THREE.SphereGeometry(2.0, 16, 16);
  const fbOuterMat = new THREE.MeshBasicMaterial({
    color: 0xff4400,
    transparent: true,
    opacity: 0.4,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  const fbOuter = new THREE.Mesh(fbOuterGeom, fbOuterMat);
  fbOuter.position.copy(impact.impactPoint);
  fbOuter.renderOrder = 1001;
  impact.earthMesh.add(fbOuter);

  // 存储火球各层 (用fireball字段存内核, 其他存在lavaParticles临时)
  impact.fireball = fbCore;
  // 把中层和外层也添加为"假粒子"便于统一管理
  (impact as any)._fbMid = fbMid;
  (impact as any)._fbOuter = fbOuter;

  // === 爆炸闪光 (多次脉冲) ===
  const explosionLight = new THREE.PointLight(0xffdd88, 20, 25);
  explosionLight.position.copy(impact.impactPoint.clone().add(impactNormal.clone().multiplyScalar(1)));
  impact.earthMesh.add(explosionLight);
  impact.impactFlash = explosionLight;

  // === 地面火焰扩散 (用粒子而非环) ===
  const tangent1f = new THREE.Vector3(1, 0, 0).cross(impactNormal).normalize();
  if (tangent1f.length() < 0.01) tangent1f.set(0, 1, 0).cross(impactNormal).normalize();
  const tangent2f = impactNormal.clone().cross(tangent1f).normalize();
  for (let i = 0; i < 20; i++) {
    const angle = (i / 20) * Math.PI * 2 + Math.random() * 0.3;
    const dir = tangent1f.clone().multiplyScalar(Math.cos(angle))
      .add(tangent2f.clone().multiplyScalar(Math.sin(angle)));
    const pMesh = new THREE.Mesh(
      sharedSphereGeom,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color().setHSL(0.04 + Math.random() * 0.04, 1, 0.4 + Math.random() * 0.2),
        transparent: true, opacity: 0.9, depthTest: false,
      })
    );
    pMesh.scale.setScalar(0.08 + Math.random() * 0.1);
    pMesh.position.copy(impact.impactPoint);
    pMesh.renderOrder = 1000;
    impact.earthMesh.add(pMesh);

    impact.lavaParticles.push({
      mesh: pMesh,
      velocity: dir.multiplyScalar(3 + Math.random() * 2),
      life: 1.0,
      maxLife: 2.5 + Math.random() * 1.0,
      type: 'lava',
    });
  }

  // === 高速发光熔岩弧线 (100个, 细小) - 使用发光Sprite ===
  for (let i = 0; i < 100; i++) {
    const lavaColor = new THREE.Color().setHSL(
      0.02 + Math.random() * 0.08, 1, 0.4 + Math.random() * 0.5
    );
    const spriteMat = new THREE.SpriteMaterial({
      map: getGlowTexture(),
      color: lavaColor,
      transparent: true,
      opacity: 1,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    const lavaSprite = new THREE.Sprite(spriteMat);
    lavaSprite.scale.setScalar(0.1 + Math.random() * 0.25);
    lavaSprite.position.copy(impact.impactPoint);
    lavaSprite.renderOrder = 998;
    impact.earthMesh.add(lavaSprite);

    // 喷射方向: 主要沿法线向外, 有较大随机偏移
    const spreadAngle = Math.random() * Math.PI * 0.7; // 0-126度扇面
    const theta = Math.random() * Math.PI * 2;
    const dir = new THREE.Vector3(
      Math.sin(spreadAngle) * Math.cos(theta),
      Math.sin(spreadAngle) * Math.sin(theta),
      Math.cos(spreadAngle)
    );
    // 将dir从法线坐标系变换到世界坐标系
    const quat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 0, 1), impactNormal
    );
    dir.applyQuaternion(quat);

    const speed = 3 + Math.random() * 8;

    impact.lavaParticles.push({
      mesh: lavaSprite,
      velocity: dir.multiplyScalar(speed),
      life: 1.0,
      maxLife: 1.5 + Math.random() * 2.0,
      type: 'lava',
    });
  }

  // === 蘑菇云: 只生成初始底部爆发粒子, 柱体和顶盖在updateExplosion中持续生成 ===
  // 底部爆发热浪 (贴地横向扩散的明亮粒子) - 使用Sprite+烟雾纹理
  for (let i = 0; i < 12; i++) {
    const spriteMat = new THREE.SpriteMaterial({
      map: getSmokeTexture(),
      color: new THREE.Color(0.5, 0.15, 0.03),
      transparent: true,
      opacity: 0.85,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.scale.setScalar(0.5 + Math.random() * 0.6);
    sprite.position.copy(impact.impactPoint);
    sprite.renderOrder = 995;
    impact.earthMesh.add(sprite);

    // 横向扩散 + 微微向上
    const angle = (i / 12) * Math.PI * 2 + Math.random() * 0.5;
    const t1 = new THREE.Vector3(1, 0, 0).cross(impactNormal);
    if (t1.length() < 0.01) t1.set(0, 1, 0).cross(impactNormal);
    t1.normalize();
    const t2 = impactNormal.clone().cross(t1).normalize();
    const lateralDir = t1.clone().multiplyScalar(Math.cos(angle))
      .add(t2.clone().multiplyScalar(Math.sin(angle)));
    const vel = lateralDir.multiplyScalar(3 + Math.random() * 2)
      .add(impactNormal.clone().multiplyScalar(1 + Math.random()));

    impact.smokeParticles.push({
      mesh: sprite,
      velocity: vel,
      life: 1.0,
      maxLife: 2.0 + Math.random() * 0.5,
      type: 'smoke',
    });
  }

  // 标记蘑菇云持续生成状态
  (impact as any)._mushroomSpawnTimer = 0;
  (impact as any)._mushroomColumnHeight = 0;

  // === 第二波冲击波 (粒子环而非几何环) ===
  const tangent1 = new THREE.Vector3(1, 0, 0).cross(impactNormal).normalize();
  if (tangent1.length() < 0.01) tangent1.set(0, 1, 0).cross(impactNormal).normalize();
  const tangent2 = impactNormal.clone().cross(tangent1).normalize();
  for (let i = 0; i < 24; i++) {
    const angle = (i / 24) * Math.PI * 2 + Math.random() * 0.2;
    const dir = tangent1.clone().multiplyScalar(Math.cos(angle))
      .add(tangent2.clone().multiplyScalar(Math.sin(angle)));
    // 略微向法线方向偏移
    dir.add(impactNormal.clone().multiplyScalar(0.1 + Math.random() * 0.1));
    dir.normalize();
    const pMesh = new THREE.Mesh(
      sharedSphereGeom,
      new THREE.MeshBasicMaterial({
        color: 0xffaa44, transparent: true, opacity: 0.5, depthTest: false,
      })
    );
    pMesh.scale.setScalar(0.1 + Math.random() * 0.08);
    pMesh.position.copy(impact.impactPoint);
    pMesh.renderOrder = 996;
    impact.earthMesh.add(pMesh);

    impact.lavaParticles.push({
      mesh: pMesh,
      velocity: dir.multiplyScalar(20 + Math.random() * 10),
      life: 1.0,
      maxLife: 2.0 + Math.random() * 0.5,
      type: 'lava',
    });
  }
}

// ===== 阶段4: 巨型爆炸 =====
function updateExplosion(impact: AsteroidImpact, delta: number) {
  impact.timer += delta;
  const t = impact.timer;
  const impactNormal = impact.impactPoint.clone().normalize();

  // === 火球发光演化 (AdditiveBlending, 控制范围不超过地球半径的20%) ===
  if (impact.fireball) {
    // 内核: 快速膨胀然后收缩消失, 有脉冲闪烁
    const pulse = 1 + Math.sin(t * 40) * 0.15 + Math.sin(t * 67) * 0.08;
    const coreScale = t < 0.8
      ? 0.4 + t * 1.5  // 膨胀: 0.4→1.6
      : Math.max(0.1, 1.6 - (t - 0.8) * 1.5); // 收缩
    impact.fireball.scale.setScalar(coreScale * pulse);
    const coreMat = impact.fireball.material as THREE.MeshBasicMaterial;
    // 颜色: 白→亮黄→橙 (基于AdditiveBlending, 颜色偏亮)
    if (t < 0.3) coreMat.color.setRGB(1, 1, 0.9);
    else if (t < 1.0) coreMat.color.setRGB(1, 0.85 - (t - 0.3) * 0.4, 0.3);
    else coreMat.color.setRGB(1, 0.4, 0.1);
    coreMat.opacity = t < 1.2 ? 1.0 : Math.max(0, 1.0 - (t - 1.2) * 1.5);

    if (coreMat.opacity <= 0) {
      impact.earthMesh.remove(impact.fireball);
      impact.fireball = null;
    }
  }

  // 中层辉光
  const fbMid = (impact as any)._fbMid as THREE.Mesh | null;
  if (fbMid) {
    const pulse = 1 + Math.sin(t * 25) * 0.1;
    const midScale = t < 1.0
      ? 0.8 + t * 1.5  // 膨胀: 0.8→2.3
      : Math.max(0.3, 2.3 - (t - 1.0) * 1.2);
    fbMid.scale.setScalar(midScale * pulse);
    const midMat = fbMid.material as THREE.MeshBasicMaterial;
    // 黄橙→深橙红
    midMat.color.setRGB(1, 0.7 - Math.min(t * 0.15, 0.4), 0.1);
    midMat.opacity = t < 1.5 ? 0.7 : Math.max(0, 0.7 - (t - 1.5) * 0.6);
    if (midMat.opacity <= 0) {
      impact.earthMesh.remove(fbMid);
      (impact as any)._fbMid = null;
    }
  }

  // 外层晕光 (最慢消失, 保持发光感)
  const fbOuter = (impact as any)._fbOuter as THREE.Mesh | null;
  if (fbOuter) {
    const outerScale = 1.5 + t * 1.0; // 缓慢扩散, 最大约3.5
    fbOuter.scale.setScalar(outerScale);
    const outerMat = fbOuter.material as THREE.MeshBasicMaterial;
    outerMat.color.setRGB(1, 0.3, 0.05);
    outerMat.opacity = t < 2.0 ? 0.4 : Math.max(0, 0.4 - (t - 2.0) * 0.5);
    if (outerMat.opacity <= 0) {
      impact.earthMesh.remove(fbOuter);
      (impact as any)._fbOuter = null;
    }
  }

  // === 爆炸点光源 (强烈持续照亮周围) ===
  if (impact.impactFlash) {
    // 前0.5秒强光, 然后缓慢衰减
    if (t < 0.1) impact.impactFlash.intensity = 20;
    else if (t < 0.5) impact.impactFlash.intensity = 20 * (1 - (t - 0.1) / 0.4) + 8;
    else impact.impactFlash.intensity = Math.max(0, 8 - (t - 0.5) * 5);
    // 颜色: 白→黄→橙
    if (t < 0.3) impact.impactFlash.color.setRGB(1, 1, 0.9);
    else if (t < 1.0) impact.impactFlash.color.setRGB(1, 0.7, 0.3);
    else impact.impactFlash.color.setRGB(1, 0.4, 0.1);

    if (impact.impactFlash.intensity <= 0) {
      impact.earthMesh.remove(impact.impactFlash);
      impact.impactFlash = null;
    }
  }

  // === 熔岩粒子飞射 ===
  for (let i = impact.lavaParticles.length - 1; i >= 0; i--) {
    const p = impact.lavaParticles[i];
    p.life -= delta / p.maxLife;

    if (p.life <= 0) {
      impact.earthMesh.remove(p.mesh);
      (p.mesh.material as THREE.Material).dispose();
      impact.lavaParticles.splice(i, 1);
      continue;
    }

    p.mesh.position.add(p.velocity.clone().multiplyScalar(delta));
    // 重力
    const toCenter = p.mesh.position.clone().negate().normalize();
    p.velocity.add(toCenter.multiplyScalar(4 * delta));
    p.velocity.multiplyScalar(0.99);

    const mat = p.mesh.material as THREE.MeshBasicMaterial;
    mat.color.setHSL(0.04, 1, 0.2 + p.life * 0.5);
    mat.opacity = Math.min(1, p.life * 1.2);
    p.mesh.scale.setScalar(Math.max(0.02, p.mesh.scale.x * (1 - delta * 0.3)));
  }

  // === 蘑菇云: 持续喷涌生成 (前2秒不断向上喷出新烟尘) ===
  const spawnTimer = ((impact as any)._mushroomSpawnTimer || 0) + delta;
  (impact as any)._mushroomSpawnTimer = spawnTimer;
  const columnHeight = (impact as any)._mushroomColumnHeight || 0;

  if (t < 2.0 && getTotalParticleCount() < MAX_PARTICLES - 20) {
    // 每0.04秒生成一批 (约25帧/秒)
    if (spawnTimer > 0.04) {
      (impact as any)._mushroomSpawnTimer = 0;
      const batchCount = t < 0.5 ? 4 : (t < 1.0 ? 3 : 2); // 前期密后期疏

      for (let j = 0; j < batchCount; j++) {
        const isColumn = Math.random() < 0.6; // 60%柱体, 40%顶盖
        const size = isColumn ? (0.3 + Math.random() * 0.4) : (0.4 + Math.random() * 0.6);

        // 用Sprite+烟雾纹理替代纯色球体
        const warmth = isColumn ? 0.3 : 0.1;
        const smokeColor = new THREE.Color().setHSL(
          0.06 + Math.random() * 0.04,
          warmth + Math.random() * 0.2,
          0.08 + Math.random() * 0.12
        );
        const spriteMat = new THREE.SpriteMaterial({
          map: getSmokeTexture(),
          color: smokeColor,
          transparent: true,
          opacity: 0.7 + Math.random() * 0.15,
          depthTest: false,
        });
        const pSprite = new THREE.Sprite(spriteMat);
        pSprite.scale.setScalar(size);
        // 从撞击点或当前柱体顶部附近生成
        const spawnHeight = isColumn ? Math.random() * columnHeight * 0.3 : columnHeight * (0.5 + Math.random() * 0.5);
        const spawnPos = impact.impactPoint.clone()
          .add(impactNormal.clone().multiplyScalar(spawnHeight))
          .add(new THREE.Vector3(
            (Math.random() - 0.5) * 0.8,
            (Math.random() - 0.5) * 0.8,
            (Math.random() - 0.5) * 0.8,
          ));
        pSprite.position.copy(spawnPos);
        pSprite.renderOrder = isColumn ? 995 : 994;
        impact.earthMesh.add(pSprite);

        // 速度
        let vel: THREE.Vector3;
        if (isColumn) {
          // 柱体: 强上升, 很少横向
          vel = impactNormal.clone().multiplyScalar(2.5 + Math.random() * 2)
            .add(new THREE.Vector3(
              (Math.random() - 0.5) * 0.3,
              (Math.random() - 0.5) * 0.3,
              (Math.random() - 0.5) * 0.3,
            ));
        } else {
          // 顶盖: 中等上升 + 横向扩散
          const angle = Math.random() * Math.PI * 2;
          const t1 = new THREE.Vector3(1, 0, 0).cross(impactNormal);
          if (t1.length() < 0.01) t1.set(0, 1, 0).cross(impactNormal);
          t1.normalize();
          const t2 = impactNormal.clone().cross(t1).normalize();
          const lateral = t1.clone().multiplyScalar(Math.cos(angle))
            .add(t2.clone().multiplyScalar(Math.sin(angle)));
          vel = impactNormal.clone().multiplyScalar(1 + Math.random() * 1.5)
            .add(lateral.multiplyScalar(1 + Math.random() * 1.5));
        }

        impact.smokeParticles.push({
          mesh: pSprite,
          velocity: vel,
          life: 1.0,
          maxLife: 2.5 + Math.random() * 1.5,
          type: 'smoke',
        });
      }
      // 柱体高度增长
      (impact as any)._mushroomColumnHeight = Math.min(columnHeight + delta * 4, 6);
    }
  }

  // === 蘑菇云粒子动力学 ===
  for (let i = impact.smokeParticles.length - 1; i >= 0; i--) {
    const p = impact.smokeParticles[i];
    p.life -= delta / p.maxLife;

    if (p.life <= 0) {
      impact.earthMesh.remove(p.mesh);
      (p.mesh.material as THREE.Material).dispose();
      impact.smokeParticles.splice(i, 1);
      continue;
    }

    const age = 1 - p.life;
    const mat = p.mesh.material as (THREE.MeshBasicMaterial | THREE.SpriteMaterial);
    const posFromImpact = p.mesh.position.clone().sub(impact.impactPoint);
    const height = posFromImpact.dot(impactNormal); // 沿法线高度

    // 浮力: 热气上升 (越低越强)
    if (height < 5) {
      const buoyancy = (1 - height / 5) * 1.5;
      p.velocity.add(impactNormal.clone().multiplyScalar(buoyancy * delta));
    }

    // 顶盖效果: 到达高处后横向翻卷
    if (height > 4) {
      // 向外翻卷 (模拟蘑菇顶的卷曲)
      const outDir = posFromImpact.clone().sub(impactNormal.clone().multiplyScalar(height));
      if (outDir.length() > 0.01) {
        outDir.normalize();
        p.velocity.add(outDir.multiplyScalar(1.5 * delta));
      } else {
        // 正上方的粒子随机向外推
        const randDir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5)
          .sub(impactNormal.clone().multiplyScalar(0.5)).normalize();
        p.velocity.add(randDir.multiplyScalar(0.8 * delta));
      }
      // 减弱上升
      const upComp = p.velocity.dot(impactNormal);
      if (upComp > 0.3) {
        p.velocity.add(impactNormal.clone().multiplyScalar(-upComp * 0.5 * delta));
      }
    }

    // 翻滚湍流 (伪随机扰动)
    const turbulence = 0.8 * delta;
    p.velocity.add(new THREE.Vector3(
      (Math.random() - 0.5) * turbulence,
      (Math.random() - 0.5) * turbulence,
      (Math.random() - 0.5) * turbulence,
    ));

    p.mesh.position.add(p.velocity.clone().multiplyScalar(delta));
    p.velocity.multiplyScalar(0.97); // 空气阻力

    // 膨胀 (模拟烟雾扩散, 限制最大尺寸)
    const currentScale = p.mesh.scale.x;
    if (currentScale < 1.2) {
      const growRate = age < 0.15 ? 0.8 : 0.2;
      p.mesh.scale.setScalar(currentScale + delta * growRate);
    }

    // 透明度: 稳态→消散
    if (p.life < 0.3) {
      mat.opacity = (p.life / 0.3) * 0.65;
    }

    // 颜色演化: 底部热→顶部冷
    if (height < 2) {
      // 基部: 暗橙发光
      mat.color.setHSL(0.05, 0.6, 0.12 + p.life * 0.08);
    } else if (height > 5) {
      // 顶部: 冷灰
      mat.color.setHSL(0.07, 0.1, 0.12 + (1 - p.life) * 0.05);
    }
  }

  // 继续更新残留尾迹
  updateTrailParticles(impact, delta);
  updateExplosionParticles(impact.ejectaParticles, impact.earthMesh, delta, false);

  // 过渡到尘幕
  if (impact.timer >= 3) {
    enterAftermath(impact);
  }
}

function updateExplosionParticles(
  particles: ExplosionParticle[],
  earthMesh: THREE.Mesh,
  delta: number,
  gravity: boolean
) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= delta / p.maxLife;

    if (p.life <= 0) {
      earthMesh.remove(p.mesh);
      (p.mesh.material as THREE.Material).dispose();
      particles.splice(i, 1);
      continue;
    }

    p.mesh.position.add(p.velocity.clone().multiplyScalar(delta));

    // 重力 (朝向地球中心方向)
    if (gravity) {
      const toCenter = p.mesh.position.clone().negate().normalize();
      p.velocity.add(toCenter.multiplyScalar(5 * delta));
    }
    p.velocity.multiplyScalar(0.98);

    // 视觉衰减
    const mat = p.mesh.material as THREE.MeshBasicMaterial;
    mat.opacity = Math.max(0, p.life * 0.9);
    const scale = p.mesh.scale.x * (1 - delta * 0.3);
    p.mesh.scale.setScalar(Math.max(0.05, scale));
  }
}

// ===== 进入阶段5 =====
function enterAftermath(impact: AsteroidImpact) {
  impact.phase = 'aftermath';
  impact.timer = 0;

  const impactNormal = impact.impactPoint.clone().normalize();

  // 撞击点持续发光 (模拟熔岩坑)
  const craterGlow = new THREE.PointLight(0xff4400, 5, 12);
  craterGlow.position.copy(impact.impactPoint.clone().add(impactNormal.clone().multiplyScalar(0.5)));
  impact.earthMesh.add(craterGlow);
  (impact as any)._craterGlow = craterGlow;

  // 撞击点发光圆盘 (地面熔岩坑视觉)
  const craterDiscGeom = new THREE.CircleGeometry(0.8, 16);
  const craterDiscMat = new THREE.MeshBasicMaterial({
    color: 0xff3300,
    transparent: true,
    opacity: 0.6,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  const craterDisc = new THREE.Mesh(craterDiscGeom, craterDiscMat);
  craterDisc.position.copy(impact.impactPoint.clone().add(impactNormal.clone().multiplyScalar(0.1)));
  craterDisc.lookAt(impact.impactPoint.clone().add(impactNormal));
  craterDisc.renderOrder = 990;
  impact.earthMesh.add(craterDisc);
  (impact as any)._craterDisc = craterDisc;

  // 尘埃球壳 (半透明扩散)
  const dustGeom = new THREE.SphereGeometry(5, 24, 24);
  const dustMat = new THREE.MeshBasicMaterial({
    color: 0x664433,
    transparent: true,
    opacity: 0,
    side: THREE.BackSide,
    depthTest: false,
  });
  const dustShell = new THREE.Mesh(dustGeom, dustMat);
  dustShell.renderOrder = 900;
  impact.earthMesh.add(dustShell);
  impact.dustShell = dustShell;

  // 余烬粒子 (从撞击点缓慢飘出的灰烬) - 发光Sprite
  for (let i = 0; i < 15; i++) {
    const emberColor = new THREE.Color().setHSL(0.05, 0.8, 0.3 + Math.random() * 0.2);
    const emberMat = new THREE.SpriteMaterial({
      map: getGlowTexture(),
      color: emberColor,
      transparent: true,
      opacity: 0.7,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    const emberSprite = new THREE.Sprite(emberMat);
    emberSprite.scale.setScalar(0.06 + Math.random() * 0.08);
    emberSprite.position.copy(impact.impactPoint);
    emberSprite.renderOrder = 991;
    impact.earthMesh.add(emberSprite);

    const vel = impactNormal.clone().multiplyScalar(1 + Math.random() * 2)
      .add(new THREE.Vector3(
        (Math.random() - 0.5) * 2,
        (Math.random() - 0.5) * 2,
        (Math.random() - 0.5) * 2,
      ));
    impact.smokeParticles.push({
      mesh: emberSprite,
      velocity: vel,
      life: 1.0,
      maxLife: 2.0 + Math.random() * 1.0,
      type: 'smoke',
    });
  }
}

// ===== 阶段5: 全球尘幕 =====
function updateAftermath(impact: AsteroidImpact, delta: number) {
  impact.timer += delta;

  // 尘幕升起+消散
  if (impact.dustShell) {
    const mat = impact.dustShell.material as THREE.MeshBasicMaterial;
    if (impact.timer < 1.5) {
      mat.opacity = Math.min(0.12, impact.timer * 0.08);
    } else {
      mat.opacity = Math.max(0, 0.12 - (impact.timer - 1.5) * 0.08);
    }
  }

  // 撞击坑发光衰减
  const craterGlow = (impact as any)._craterGlow as THREE.PointLight | null;
  if (craterGlow) {
    craterGlow.intensity = Math.max(0, 5 * (1 - impact.timer / 3));
  }
  const craterDisc = (impact as any)._craterDisc as THREE.Mesh | null;
  if (craterDisc) {
    const discMat = craterDisc.material as THREE.MeshBasicMaterial;
    discMat.opacity = Math.max(0, 0.6 * (1 - impact.timer / 3));
  }

  // 光照变暗+恢复
  if (impact.ambientLight) {
    if (impact.timer < 1.5) {
      const darkFactor = 1 - (impact.timer / 1.5) * 0.25;
      impact.ambientLight.intensity = impact.originalAmbientIntensity * darkFactor;
    } else {
      const recoverFactor = 0.75 + ((impact.timer - 1.5) / 1.5) * 0.25;
      impact.ambientLight.intensity = impact.originalAmbientIntensity * Math.min(1, recoverFactor);
    }
  }

  // 清理残留粒子
  updateExplosionParticles(impact.lavaParticles, impact.earthMesh, delta, true);
  updateExplosionParticles(impact.ejectaParticles, impact.earthMesh, delta, true);
  for (let i = impact.smokeParticles.length - 1; i >= 0; i--) {
    const p = impact.smokeParticles[i];
    p.life -= delta / p.maxLife;
    if (p.life <= 0) {
      impact.earthMesh.remove(p.mesh);
      (p.mesh.material as THREE.Material).dispose();
      impact.smokeParticles.splice(i, 1);
    } else {
      const mat = p.mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = Math.max(0, p.life * 0.6);
      p.mesh.position.add(p.velocity.clone().multiplyScalar(delta));
      p.velocity.multiplyScalar(0.97);
    }
  }

  // 结束
  if (impact.timer >= 3) {
    impact.phase = 'done';
  }
}

// ===== 清理 =====
function cleanupImpact(impact: AsteroidImpact) {
  const earth = impact.earthMesh;

  // 清理所有粒子
  impact.trailParticles.forEach(p => {
    earth.remove(p.mesh);
    (p.mesh.material as THREE.Material).dispose();
  });
  impact.ejectaParticles.forEach(p => {
    earth.remove(p.mesh);
    (p.mesh.material as THREE.Material).dispose();
  });
  impact.lavaParticles.forEach(p => {
    earth.remove(p.mesh);
    (p.mesh.material as THREE.Material).dispose();
  });
  impact.smokeParticles.forEach(p => {
    earth.remove(p.mesh);
    (p.mesh.material as THREE.Material).dispose();
  });
  impact.debrisFragments.forEach(d => {
    earth.remove(d.mesh);
    d.trail.forEach(t => { earth.remove(t); t.geometry.dispose(); });
  });

  if (impact.fireball) earth.remove(impact.fireball);
  if ((impact as any)._fbMid) earth.remove((impact as any)._fbMid);
  if ((impact as any)._fbOuter) earth.remove((impact as any)._fbOuter);
  if ((impact as any)._flashSphere) earth.remove((impact as any)._flashSphere);
  if ((impact as any)._craterGlow) earth.remove((impact as any)._craterGlow);
  if ((impact as any)._craterDisc) earth.remove((impact as any)._craterDisc);
  if (impact.shockwaveRing) earth.remove(impact.shockwaveRing);
  if (impact.impactFlash) earth.remove(impact.impactFlash);
  if (impact.dustShell) { earth.remove(impact.dustShell); impact.dustShell.geometry.dispose(); }
  if (impact.asteroidGroup.parent) earth.remove(impact.asteroidGroup);

  // 恢复光照
  if (impact.ambientLight) {
    impact.ambientLight.intensity = impact.originalAmbientIntensity;
  }
}

// ===== 主更新循环 (导出) =====
export function updateAsteroidImpacts(delta: number) {
  for (let i = activeImpacts.length - 1; i >= 0; i--) {
    const impact = activeImpacts[i];

    switch (impact.phase) {
      case 'deep_space':
        updateDeepSpace(impact, delta);
        break;
      case 'atmosphere':
        updateAtmosphere(impact, delta);
        break;
      case 'impact':
        updateImpact(impact, delta);
        break;
      case 'explosion':
        updateExplosion(impact, delta);
        break;
      case 'aftermath':
        updateAftermath(impact, delta);
        break;
      case 'done':
        cleanupImpact(impact);
        activeImpacts.splice(i, 1);
        break;
    }
  }
}
