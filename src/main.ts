import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { spawnAsteroidImpact, updateAsteroidImpacts, getCameraShakeOffset } from './asteroid-impact';

// ===== 场景初始化 =====
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 100000);
camera.position.set(0, 800, 1500);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(window.devicePixelRatio);
document.getElementById('app')!.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.05;
controls.minDistance = 10;
controls.maxDistance = 50000;

// ===== 纹理加载器 =====
const textureLoader = new THREE.TextureLoader();

const TEXTURE_BASE = './textures/';

function loadTexture(filename: string): THREE.Texture {
  const texture = textureLoader.load(TEXTURE_BASE + filename);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// ===== 背景星空 =====
const starGeometry = new THREE.BufferGeometry();
const starCount = 10000;
const starPositions = new Float32Array(starCount * 3);
for (let i = 0; i < starCount * 3; i++) {
  starPositions[i] = (Math.random() - 0.5) * 80000;
}
starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
const starMaterial = new THREE.PointsMaterial({ color: 0xffffff, size: 1.5 });
scene.add(new THREE.Points(starGeometry, starMaterial));

// 银河背景
const bgTexture = loadTexture('2k_stars_milky_way.jpg');
scene.background = bgTexture;

// ===== 光源 =====
const ambientLight = new THREE.AmbientLight(0x404040);
scene.add(ambientLight);
const pointLight = new THREE.PointLight(0xffffff, 2, 0, 0);
pointLight.position.set(0, 0, 0);
scene.add(pointLight);

// ===== 天体数据定义 =====
// 数据来源: NASA/JPL DE440, IAU, Archinal et al. 2018
//
// 缩放策略:
//   距离: distance = 200 * AU^0.5 + 50 (保持正确比例但压缩外太阳系以便可视化)
//   半径: 岩质行星按真实比例(地球=10), 气态行星使用sqrt压缩
//   公转速度: 严格按照开普勒第三定律比例 (ω ∝ 1/T)
//   轴倾斜: 使用真实值(弧度)
//   自转速度: 使用真实相对比例
//
// 真实数据参考 (括号内为真实值):
//   距离(AU): 水0.387 金0.723 地1.0 火1.524 木5.203 土9.537 天19.19 海30.07
//   周期(天): 水87.97 金224.7 地365.26 火686.97 木4332.5 土10783 天30769 海60357
//   半径(km): 水2439 金6052 地6371 火3390 木69911 土58232 天25362 海24622

interface CelestialBody {
  name: string;
  radius: number;
  distance: number;         // 场景距离单位
  realAU: number;           // 真实距离(AU)
  color: number;
  texture: string;
  orbitSpeed: number;       // 公转角速度 (rad/s, 按真实周期比例)
  rotationSpeed: number;    // 自转角速度 (rad/s, 按真实周期比例)
  tilt: number;             // 轴倾斜 (弧度, 真实值)
  realPeriodDays: number;   // 真实公转周期(天)
  realRotationHours: number;// 真实自转周期(小时)
  emissive?: boolean;
  moons?: MoonData[];
  ring?: { innerRadius: number; outerRadius: number; color: number; texture?: string };
}

interface MoonData {
  name: string;
  radius: number;
  distance: number;          // 场景距离单位
  realDistanceKm: number;    // 真实距离(km)
  realPeriodDays: number;    // 真实公转周期(天)
  color: number;
  texture?: string;
  orbitSpeed: number;        // 公转角速度
}

// 基础速度因子: 地球公转 ≈ 0.3 rad/s (约21秒完成一圈)
const BASE_ORBIT_SPEED = 0.3;
// 地球自转速度 (加速以便肉眼可见, 约12秒一圈)
const BASE_ROTATION_SPEED = 0.5;

const celestialData: CelestialBody[] = [
  {
    // 水星: 半长轴 0.387 AU, 周期 87.97天, 半径 2439km, 轴倾 0.034°, 自转 1407.6小时
    name: '水星 Mercury', radius: 3.8, distance: 175, realAU: 0.387,
    color: 0xb5b5b5, texture: '2k_mercury.jpg',
    orbitSpeed: BASE_ORBIT_SPEED * (365.26 / 87.97),    // 4.152× 地球
    rotationSpeed: BASE_ROTATION_SPEED * (23.934 / 1407.6), // 0.017× 地球 (极慢)
    tilt: 0.034 * Math.PI / 180,  // 0.034° → 0.000593 rad
    realPeriodDays: 87.97, realRotationHours: 1407.6,
  },
  {
    // 金星: 半长轴 0.723 AU, 周期 224.7天, 半径 6052km, 轴倾 177.36°, 自转 -5832.5小时(逆行)
    name: '金星 Venus', radius: 9.5, distance: 220, realAU: 0.723,
    color: 0xe8cda0, texture: '2k_venus_surface.jpg',
    orbitSpeed: BASE_ORBIT_SPEED * (365.26 / 224.70),   // 1.626× 地球
    rotationSpeed: -BASE_ROTATION_SPEED * (23.934 / 5832.5), // -0.0041× 地球 (逆行极慢)
    tilt: 177.36 * Math.PI / 180,  // 177.36° → 3.096 rad (几乎倒转)
    realPeriodDays: 224.70, realRotationHours: -5832.5,
  },
  {
    // 地球: 半长轴 1.000 AU, 周期 365.26天, 半径 6371km, 轴倾 23.44°, 自转 23.934小时
    name: '地球 Earth', radius: 10, distance: 250, realAU: 1.000,
    color: 0x4488ff, texture: '2k_earth_daymap.jpg',
    orbitSpeed: BASE_ORBIT_SPEED,  // 基准
    rotationSpeed: BASE_ROTATION_SPEED, // 基准
    tilt: 23.44 * Math.PI / 180,  // 23.44° → 0.4091 rad
    realPeriodDays: 365.26, realRotationHours: 23.934,
    moons: [
      // 月球: 距地球 384,400km, 周期 27.32天, 半径 1737km
      { name: '月球 Moon', radius: 2.7, distance: 22, realDistanceKm: 384400,
        realPeriodDays: 27.32, color: 0xcccccc, texture: '2k_moon.jpg',
        orbitSpeed: BASE_ORBIT_SPEED * (365.26 / 27.32) * 0.02 },
    ],
  },
  {
    // 火星: 半长轴 1.524 AU, 周期 686.97天, 半径 3390km, 轴倾 25.19°, 自转 24.623小时
    name: '火星 Mars', radius: 5.3, distance: 297, realAU: 1.524,
    color: 0xc1440e, texture: '2k_mars.jpg',
    orbitSpeed: BASE_ORBIT_SPEED * (365.26 / 686.97),   // 0.532× 地球
    rotationSpeed: BASE_ROTATION_SPEED * (23.934 / 24.623), // 0.972× 地球 (接近)
    tilt: 25.19 * Math.PI / 180,  // 25.19° → 0.4396 rad
    realPeriodDays: 686.97, realRotationHours: 24.623,
    moons: [
      // 火卫一: 距火星 9,376km, 周期 0.319天, 半径 11.1km
      { name: '火卫一 Phobos', radius: 1.0, distance: 11, realDistanceKm: 9376,
        realPeriodDays: 0.319, color: 0x998877,
        orbitSpeed: BASE_ORBIT_SPEED * (365.26 / 0.319) * 0.003 },
      // 火卫二: 距火星 23,458km, 周期 1.263天, 半径 6.2km
      { name: '火卫二 Deimos', radius: 0.7, distance: 16, realDistanceKm: 23458,
        realPeriodDays: 1.263, color: 0x887766,
        orbitSpeed: BASE_ORBIT_SPEED * (365.26 / 1.263) * 0.003 },
    ],
  },
  {
    // 木星: 半长轴 5.203 AU, 周期 4332.5天, 半径 69911km, 轴倾 3.13°, 自转 9.925小时
    name: '木星 Jupiter', radius: 40, distance: 506, realAU: 5.203,
    color: 0xd4a574, texture: '2k_jupiter.jpg',
    orbitSpeed: BASE_ORBIT_SPEED * (365.26 / 4332.52),  // 0.0843× 地球
    rotationSpeed: BASE_ROTATION_SPEED * (23.934 / 9.925), // 2.41× 地球 (最快自转)
    tilt: 3.13 * Math.PI / 180,  // 3.13° → 0.0546 rad
    realPeriodDays: 4332.52, realRotationHours: 9.925,
    moons: [
      // 木卫一 Io: 距木星 421,700km, 周期 1.769天, 半径 1822km
      { name: '木卫一 Io', radius: 3.0, distance: 52, realDistanceKm: 421700,
        realPeriodDays: 1.769, color: 0xffff44,
        orbitSpeed: 0.25 },
      // 木卫二 Europa: 距木星 671,034km, 周期 3.551天, 半径 1561km
      { name: '木卫二 Europa', radius: 2.5, distance: 63, realDistanceKm: 671034,
        realPeriodDays: 3.551, color: 0xaaddff,
        orbitSpeed: 0.25 * (1.769 / 3.551) },
      // 木卫三 Ganymede: 距木星 1,070,400km, 周期 7.155天, 半径 2631km
      { name: '木卫三 Ganymede', radius: 4.2, distance: 78, realDistanceKm: 1070400,
        realPeriodDays: 7.155, color: 0xbbbbbb,
        orbitSpeed: 0.25 * (1.769 / 7.155) },
      // 木卫四 Callisto: 距木星 1,882,700km, 周期 16.689天, 半径 2410km
      { name: '木卫四 Callisto', radius: 3.8, distance: 98, realDistanceKm: 1882700,
        realPeriodDays: 16.689, color: 0x666655,
        orbitSpeed: 0.25 * (1.769 / 16.689) },
    ],
  },
  {
    // 土星: 半长轴 9.537 AU, 周期 10783天, 半径 58232km, 轴倾 26.73°, 自转 10.656小时
    name: '土星 Saturn', radius: 35, distance: 668, realAU: 9.537,
    color: 0xead6a6, texture: '2k_saturn.jpg',
    orbitSpeed: BASE_ORBIT_SPEED * (365.26 / 10783.05), // 0.0339× 地球
    rotationSpeed: BASE_ROTATION_SPEED * (23.934 / 10.656), // 2.25× 地球
    tilt: 26.73 * Math.PI / 180,  // 26.73° → 0.4665 rad
    realPeriodDays: 10783.05, realRotationHours: 10.656,
    ring: { innerRadius: 42, outerRadius: 70, color: 0xc8a86e, texture: '2k_saturn_ring_alpha.png' },
    // 土星环: 内径 66,900km(1.15倍半径), 外径 140,220km(2.41倍半径)
    moons: [
      // 土卫一 Mimas: 距土星 185,520km, 周期 0.942天, 半径 198km
      { name: '土卫一 Mimas', radius: 1.0, distance: 44, realDistanceKm: 185520,
        realPeriodDays: 0.942, color: 0xcccccc,
        orbitSpeed: 0.3 },
      // 土卫二 Enceladus: 距土星 238,020km, 周期 1.370天, 半径 252km
      { name: '土卫二 Enceladus', radius: 1.3, distance: 50, realDistanceKm: 238020,
        realPeriodDays: 1.370, color: 0xffffff,
        orbitSpeed: 0.3 * (0.942 / 1.370) },
      // 土卫五 Rhea: 距土星 527,040km, 周期 4.518天, 半径 764km
      { name: '土卫五 Rhea', radius: 1.8, distance: 62, realDistanceKm: 527040,
        realPeriodDays: 4.518, color: 0xaaaaaa,
        orbitSpeed: 0.3 * (0.942 / 4.518) },
      // 土卫六 Titan: 距土星 1,221,870km, 周期 15.945天, 半径 2575km
      { name: '土卫六 Titan', radius: 4.0, distance: 82, realDistanceKm: 1221870,
        realPeriodDays: 15.945, color: 0xddaa44,
        orbitSpeed: 0.3 * (0.942 / 15.945) },
    ],
  },
  {
    // 天王星: 半长轴 19.19 AU, 周期 30769天, 半径 25362km, 轴倾 97.77°, 自转 -17.24小时(逆行)
    name: '天王星 Uranus', radius: 22, distance: 927, realAU: 19.19,
    color: 0x88ccee, texture: '2k_uranus.jpg',
    orbitSpeed: BASE_ORBIT_SPEED * (365.26 / 30768.84), // 0.0119× 地球
    rotationSpeed: -BASE_ROTATION_SPEED * (23.934 / 17.24), // -1.39× 地球 (逆行)
    tilt: 97.77 * Math.PI / 180,  // 97.77° → 1.706 rad (几乎侧躺)
    realPeriodDays: 30768.84, realRotationHours: -17.24,
    ring: { innerRadius: 26, outerRadius: 33, color: 0x556677 },
    // 天王星环: 较暗淡
    moons: [
      // 天卫五 Miranda: 距天王星 129,390km, 周期 1.413天, 半径 236km
      { name: '天卫五 Miranda', radius: 1.0, distance: 27, realDistanceKm: 129390,
        realPeriodDays: 1.413, color: 0xdddddd,
        orbitSpeed: 0.25 },
      // 天卫一 Ariel: 距天王星 190,900km, 周期 2.520天, 半径 579km
      { name: '天卫一 Ariel', radius: 1.5, distance: 31, realDistanceKm: 190900,
        realPeriodDays: 2.520, color: 0xcccccc,
        orbitSpeed: 0.25 * (1.413 / 2.520) },
      // 天卫二 Umbriel: 距天王星 266,300km, 周期 4.144天, 半径 585km
      { name: '天卫二 Umbriel', radius: 1.5, distance: 35, realDistanceKm: 266300,
        realPeriodDays: 4.144, color: 0x888888,
        orbitSpeed: 0.25 * (1.413 / 4.144) },
      // 天卫三 Titania: 距天王星 435,910km, 周期 8.706天, 半径 789km
      { name: '天卫三 Titania', radius: 2.0, distance: 42, realDistanceKm: 435910,
        realPeriodDays: 8.706, color: 0xbbbbbb,
        orbitSpeed: 0.25 * (1.413 / 8.706) },
      // 天卫四 Oberon: 距天王星 583,520km, 周期 13.463天, 半径 761km
      { name: '天卫四 Oberon', radius: 1.9, distance: 50, realDistanceKm: 583520,
        realPeriodDays: 13.463, color: 0xaaaaaa,
        orbitSpeed: 0.25 * (1.413 / 13.463) },
    ],
  },
  {
    // 海王星: 半长轴 30.07 AU, 周期 60357天, 半径 24622km, 轴倾 28.32°, 自转 16.11小时
    name: '海王星 Neptune', radius: 21, distance: 1147, realAU: 30.07,
    color: 0x3344dd, texture: '2k_neptune.jpg',
    orbitSpeed: BASE_ORBIT_SPEED * (365.26 / 60357.05), // 0.00605× 地球
    rotationSpeed: BASE_ROTATION_SPEED * (23.934 / 16.11), // 1.49× 地球
    tilt: 28.32 * Math.PI / 180,  // 28.32° → 0.4943 rad
    realPeriodDays: 60357.05, realRotationHours: 16.11,
    moons: [
      // 海卫一 Triton: 距海王星 354,759km, 周期 5.877天, 半径 1353km (逆行轨道)
      { name: '海卫一 Triton', radius: 3.0, distance: 36, realDistanceKm: 354759,
        realPeriodDays: 5.877, color: 0xccddee,
        orbitSpeed: -0.15 }, // 负号表示逆行
      // 海卫二 Nereid: 距海王星 5,513,400km, 周期 360.14天, 半径 170km
      { name: '海卫二 Nereid', radius: 0.8, distance: 60, realDistanceKm: 5513400,
        realPeriodDays: 360.14, color: 0x999999,
        orbitSpeed: 0.15 * (5.877 / 360.14) },
    ],
  },
];

// ===== 创建天体 =====
interface SceneBody {
  name: string;
  mesh: THREE.Mesh;
  orbit: THREE.Object3D;
  distance: number;
  orbitSpeed: number;
  angle: number;
  label: HTMLDivElement;
  moons: SceneMoon[];
}

interface SceneMoon {
  name: string;
  mesh: THREE.Mesh;
  distance: number;
  orbitSpeed: number;
  angle: number;
  label: HTMLDivElement;
}

const bodies: SceneBody[] = [];
const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();
const allMeshes: THREE.Mesh[] = [];
const meshToName = new Map<THREE.Mesh, string>();

// 标签容器
const labelContainer = document.createElement('div');
labelContainer.id = 'labels';
document.body.appendChild(labelContainer);

function createLabel(name: string): HTMLDivElement {
  const label = document.createElement('div');
  label.className = 'body-label';
  label.textContent = name;
  labelContainer.appendChild(label);
  return label;
}

// ===== 创建太阳（带纹理） =====
const sunTexture = loadTexture('2k_sun.jpg');
const sunGeometry = new THREE.SphereGeometry(50, 64, 64);
const sunMaterial = new THREE.MeshBasicMaterial({ map: sunTexture });
const sunMesh = new THREE.Mesh(sunGeometry, sunMaterial);
scene.add(sunMesh);
allMeshes.push(sunMesh);
meshToName.set(sunMesh, '太阳 Sun');
const sunLabel = createLabel('太阳 Sun');

// 太阳光晕
const sunGlow = new THREE.Mesh(
  new THREE.SphereGeometry(55, 32, 32),
  new THREE.MeshBasicMaterial({ color: 0xffaa00, transparent: true, opacity: 0.2 })
);
scene.add(sunGlow);

// ===== 创建行星和卫星 =====
celestialData.forEach((data) => {
  // 轨道线
  const orbitCurve = new THREE.EllipseCurve(0, 0, data.distance, data.distance, 0, Math.PI * 2, false, 0);
  const orbitPoints = orbitCurve.getPoints(128);
  const orbitGeometry = new THREE.BufferGeometry().setFromPoints(
    orbitPoints.map(p => new THREE.Vector3(p.x, 0, p.y))
  );
  const orbitLine = new THREE.Line(orbitGeometry, new THREE.LineBasicMaterial({ color: 0x444444, transparent: true, opacity: 0.4 }));
  scene.add(orbitLine);

  // 行星容器
  const orbitPivot = new THREE.Object3D();
  scene.add(orbitPivot);

  // 行星（带纹理）
  const geometry = new THREE.SphereGeometry(data.radius, 64, 64);
  const planetTexture = loadTexture(data.texture);
  const material = new THREE.MeshPhongMaterial({
    map: planetTexture,
    color: 0xffffff,
    shininess: 15,
    specular: new THREE.Color(0x222222),
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.rotation.z = data.tilt;
  orbitPivot.add(mesh);
  allMeshes.push(mesh);
  meshToName.set(mesh, data.name);

  // 地球特殊处理：添加云层和夜景
  if (data.name.includes('Earth')) {
    // 云层
    const cloudTexture = loadTexture('2k_earth_clouds.jpg');
    const cloudGeometry = new THREE.SphereGeometry(data.radius * 1.02, 64, 64);
    const cloudMaterial = new THREE.MeshPhongMaterial({
      map: cloudTexture,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
    });
    const cloudMesh = new THREE.Mesh(cloudGeometry, cloudMaterial);
    mesh.add(cloudMesh);
    // 存储云层mesh以便动画中旋转
    (mesh as any)._cloudMesh = cloudMesh;

    // 夜景纹理（自发光）
    const nightTexture = loadTexture('2k_earth_nightmap.jpg');
    material.emissiveMap = nightTexture;
    material.emissive = new THREE.Color(0xffff88);
    material.emissiveIntensity = 0.3;

    // 海洋高光
    material.specular = new THREE.Color(0x333333);
    material.shininess = 25;
  }

  // 光环
  if (data.ring) {
    const ringGeometry = new THREE.RingGeometry(data.ring.innerRadius, data.ring.outerRadius, 128);
    let ringMaterial: THREE.Material;

    if (data.ring.texture) {
      const ringTexture = loadTexture(data.ring.texture);
      // 修正 UV 映射让纹理沿径向展开
      const pos = ringGeometry.attributes.position;
      const uv = ringGeometry.attributes.uv;
      const v3 = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        v3.fromBufferAttribute(pos, i);
        const len = v3.length();
        const u = (len - data.ring.innerRadius) / (data.ring.outerRadius - data.ring.innerRadius);
        uv.setXY(i, u, 0.5);
      }
      ringMaterial = new THREE.MeshBasicMaterial({
        map: ringTexture,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.8,
      });
    } else {
      ringMaterial = new THREE.MeshBasicMaterial({
        color: data.ring.color,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.5,
      });
    }

    const ringMesh = new THREE.Mesh(ringGeometry, ringMaterial);
    ringMesh.rotation.x = Math.PI / 2;
    mesh.add(ringMesh);
  }

  const label = createLabel(data.name);
  const angle = Math.random() * Math.PI * 2;

  // 卫星
  const moons: SceneMoon[] = [];
  if (data.moons) {
    data.moons.forEach((moonData) => {
      const moonGeometry = new THREE.SphereGeometry(moonData.radius, 32, 32);
      let moonMaterial: THREE.MeshPhongMaterial;

      if (moonData.texture) {
        const moonTexture = loadTexture(moonData.texture);
        moonMaterial = new THREE.MeshPhongMaterial({
          map: moonTexture,
          color: 0xffffff,
          shininess: 5,
        });
      } else {
        moonMaterial = new THREE.MeshPhongMaterial({
          color: moonData.color,
          shininess: 5,
        });
      }

      const moonMesh = new THREE.Mesh(moonGeometry, moonMaterial);
      mesh.add(moonMesh);
      allMeshes.push(moonMesh);
      meshToName.set(moonMesh, moonData.name);

      const moonLabel = createLabel(moonData.name);
      moons.push({
        name: moonData.name,
        mesh: moonMesh,
        distance: moonData.distance,
        orbitSpeed: moonData.orbitSpeed,
        angle: Math.random() * Math.PI * 2,
        label: moonLabel,
      });
    });
  }

  bodies.push({
    name: data.name,
    mesh,
    orbit: orbitPivot,
    distance: data.distance,
    orbitSpeed: data.orbitSpeed,
    angle,
    label,
    moons,
  });
});

// ===== 小行星带 (Main Asteroid Belt) =====
// 真实位置: 火星与木星之间, 2.2 - 3.2 AU
// 场景距离: 火星297, 木星506 → 小行星带 340-430
{
  const ASTEROID_COUNT = 3000;
  const BELT_INNER = 340;   // 对应 ~2.2 AU
  const BELT_OUTER = 430;   // 对应 ~3.2 AU
  const BELT_HEIGHT = 15;   // 带厚度(垂直方向散布)

  const asteroidPositions = new Float32Array(ASTEROID_COUNT * 3);
  const asteroidSizes = new Float32Array(ASTEROID_COUNT);

  for (let i = 0; i < ASTEROID_COUNT; i++) {
    const angle = Math.random() * Math.PI * 2;
    // 距离分布: 使用柯克伍德空隙模拟 (在2.5AU和2.82AU处密度较低)
    let radius = BELT_INNER + Math.random() * (BELT_OUTER - BELT_INNER);
    // 模拟柯克伍德空隙: 在特定位置降低密度
    const normalizedR = (radius - BELT_INNER) / (BELT_OUTER - BELT_INNER);
    const kirkwoodGap1 = 0.33; // ~2.5 AU (3:1共振)
    const kirkwoodGap2 = 0.69; // ~2.82 AU (5:2共振)
    if (Math.abs(normalizedR - kirkwoodGap1) < 0.04 && Math.random() < 0.7) {
      radius += (Math.random() - 0.5) * 20;
    }
    if (Math.abs(normalizedR - kirkwoodGap2) < 0.03 && Math.random() < 0.6) {
      radius += (Math.random() - 0.5) * 15;
    }

    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    // 高度呈高斯分布
    const y = (Math.random() + Math.random() + Math.random() - 1.5) * BELT_HEIGHT;

    asteroidPositions[i * 3] = x;
    asteroidPositions[i * 3 + 1] = y;
    asteroidPositions[i * 3 + 2] = z;
    // 小行星大小随机 (大部分很小, 少量较大)
    asteroidSizes[i] = 0.5 + Math.random() * Math.random() * 2.5;
  }

  const asteroidGeometry = new THREE.BufferGeometry();
  asteroidGeometry.setAttribute('position', new THREE.BufferAttribute(asteroidPositions, 3));
  asteroidGeometry.setAttribute('size', new THREE.BufferAttribute(asteroidSizes, 1));

  const asteroidMaterial = new THREE.PointsMaterial({
    color: 0x887766,
    size: 1.5,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.7,
  });

  const asteroidBelt = new THREE.Points(asteroidGeometry, asteroidMaterial);
  scene.add(asteroidBelt);

  // 小行星带缓慢整体旋转 (模拟公转, 周期约4-5年, 比火星慢比木星快)
  const asteroidBeltSpeed = BASE_ORBIT_SPEED * (365.26 / 1680); // ~4.6年周期

  // 将旋转逻辑保存以在动画循环中使用
  (window as any)._asteroidBelt = asteroidBelt;
  (window as any)._asteroidBeltSpeed = asteroidBeltSpeed;
}

// ===== 小行星撞击地球特效系统 =====

const EARTH_INDEX = 2;

// 绑定UI按钮
const btnMeteor = document.getElementById('btn-meteor');
if (btnMeteor) {
  btnMeteor.addEventListener('click', () => {
    const earthMesh = bodies[EARTH_INDEX].mesh;
    spawnAsteroidImpact(earthMesh, ambientLight);
  });
}

// ===== 双击聚焦天体 =====
let focusTarget: THREE.Object3D | null = null;
let isFocusing = false;
const focusOffset = new THREE.Vector3();

renderer.domElement.addEventListener('dblclick', (event) => {
  mouse.x = (event.clientX / window.innerWidth) * 2 - 1;
  mouse.y = -(event.clientY / window.innerHeight) * 2 + 1;

  raycaster.setFromCamera(mouse, camera);
  const intersects = raycaster.intersectObjects(allMeshes);

  if (intersects.length > 0) {
    const target = intersects[0].object as THREE.Mesh;
    focusTarget = target;
    isFocusing = true;

    const boundingSphere = target.geometry.boundingSphere;
    const radius = boundingSphere ? boundingSphere.radius : 10;
    const viewDistance = radius * 4;
    focusOffset.set(viewDistance, viewDistance * 0.5, viewDistance);
  }
});

// 按 Escape 退出聚焦
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    isFocusing = false;
    focusTarget = null;
  }
});

// ===== 控制面板逻辑 =====
let simulationSpeed = 1.0;
let labelsVisible = true;
let langMode: 'zh' | 'en' | 'both' = 'both'; // 默认双语

// 天体名称映射
const nameMap: Record<string, { zh: string; en: string }> = {
  '太阳 Sun': { zh: '太阳', en: 'Sun' },
  '水星 Mercury': { zh: '水星', en: 'Mercury' },
  '金星 Venus': { zh: '金星', en: 'Venus' },
  '地球 Earth': { zh: '地球', en: 'Earth' },
  '月球 Moon': { zh: '月球', en: 'Moon' },
  '火星 Mars': { zh: '火星', en: 'Mars' },
  '火卫一 Phobos': { zh: '火卫一', en: 'Phobos' },
  '火卫二 Deimos': { zh: '火卫二', en: 'Deimos' },
  '木星 Jupiter': { zh: '木星', en: 'Jupiter' },
  '木卫一 Io': { zh: '木卫一', en: 'Io' },
  '木卫二 Europa': { zh: '木卫二', en: 'Europa' },
  '木卫三 Ganymede': { zh: '木卫三', en: 'Ganymede' },
  '木卫四 Callisto': { zh: '木卫四', en: 'Callisto' },
  '土星 Saturn': { zh: '土星', en: 'Saturn' },
  '土卫一 Mimas': { zh: '土卫一', en: 'Mimas' },
  '土卫二 Enceladus': { zh: '土卫二', en: 'Enceladus' },
  '土卫五 Rhea': { zh: '土卫五', en: 'Rhea' },
  '土卫六 Titan': { zh: '土卫六', en: 'Titan' },
  '天王星 Uranus': { zh: '天王星', en: 'Uranus' },
  '天卫一 Ariel': { zh: '天卫一', en: 'Ariel' },
  '天卫二 Umbriel': { zh: '天卫二', en: 'Umbriel' },
  '天卫三 Titania': { zh: '天卫三', en: 'Titania' },
  '天卫四 Oberon': { zh: '天卫四', en: 'Oberon' },
  '天卫五 Miranda': { zh: '天卫五', en: 'Miranda' },
  '海王星 Neptune': { zh: '海王星', en: 'Neptune' },
  '海卫一 Triton': { zh: '海卫一', en: 'Triton' },
  '海卫二 Nereid': { zh: '海卫二', en: 'Nereid' },
};

function getDisplayName(fullName: string): string {
  const entry = nameMap[fullName];
  if (!entry) return fullName;
  switch (langMode) {
    case 'zh': return entry.zh;
    case 'en': return entry.en;
    case 'both': return `${entry.zh} ${entry.en}`;
  }
}

function updateAllLabelTexts() {
  sunLabel.textContent = getDisplayName('太阳 Sun');
  bodies.forEach((body) => {
    body.label.textContent = getDisplayName(body.name);
    body.moons.forEach((moon) => {
      moon.label.textContent = getDisplayName(moon.name);
    });
  });
}

// 标签开关
const toggleLabelsEl = document.getElementById('toggle-labels') as HTMLInputElement;
toggleLabelsEl.addEventListener('change', () => {
  labelsVisible = toggleLabelsEl.checked;
  labelContainer.classList.toggle('hidden', !labelsVisible);
});

// 语言切换
const langBtns = document.querySelectorAll('.lang-btn');
document.getElementById('lang-zh')!.addEventListener('click', () => { langMode = 'zh'; updateLangUI(); });
document.getElementById('lang-en')!.addEventListener('click', () => { langMode = 'en'; updateLangUI(); });
document.getElementById('lang-both')!.addEventListener('click', () => { langMode = 'both'; updateLangUI(); });

function updateLangUI() {
  langBtns.forEach(btn => btn.classList.remove('active'));
  document.getElementById(`lang-${langMode}`)!.classList.add('active');
  updateAllLabelTexts();
}

// 速度滑条 (非线性映射: 0-200 → 0×-20×)
const speedSlider = document.getElementById('speed-slider') as HTMLInputElement;
const speedValueEl = document.getElementById('speed-value')!;

function sliderToSpeed(val: number): number {
  // 非线性: 0→0, 50→1, 100→2, 150→5, 200→20
  if (val <= 50) return val / 50;
  if (val <= 100) return 1 + (val - 50) / 50;
  if (val <= 150) return 2 + (val - 100) / 50 * 3;
  return 5 + (val - 150) / 50 * 15;
}

speedSlider.addEventListener('input', () => {
  const val = parseInt(speedSlider.value);
  simulationSpeed = sliderToSpeed(val);
  speedValueEl.textContent = simulationSpeed < 0.1 ? '0×' : simulationSpeed.toFixed(1) + '×';
});

// 初始化标签文本
updateAllLabelTexts();

// ===== 动画循环 =====
const clock = new THREE.Clock();

function updateLabels() {
  const sunScreenPos = getScreenPosition(sunMesh, camera);
  sunLabel.style.left = sunScreenPos.x + 'px';
  sunLabel.style.top = sunScreenPos.y + 'px';
  sunLabel.style.display = sunScreenPos.visible ? 'block' : 'none';

  bodies.forEach((body) => {
    const pos = getScreenPosition(body.mesh, camera);
    body.label.style.left = pos.x + 'px';
    body.label.style.top = pos.y + 'px';
    body.label.style.display = pos.visible ? 'block' : 'none';

    body.moons.forEach((moon) => {
      const moonPos = getScreenPosition(moon.mesh, camera);
      moon.label.style.left = moonPos.x + 'px';
      moon.label.style.top = moonPos.y + 'px';
      moon.label.style.display = moonPos.visible ? 'block' : 'none';
    });
  });
}

function getScreenPosition(obj: THREE.Object3D, cam: THREE.Camera): { x: number; y: number; visible: boolean } {
  const vector = new THREE.Vector3();
  obj.getWorldPosition(vector);
  vector.project(cam);

  const x = (vector.x * 0.5 + 0.5) * window.innerWidth;
  const y = (-vector.y * 0.5 + 0.5) * window.innerHeight;
  const visible = vector.z < 1;

  return { x, y, visible };
}

function animate() {
  requestAnimationFrame(animate);
  const rawDelta = clock.getDelta();
  const delta = rawDelta * simulationSpeed;

  // 太阳自转 (真实周期25.05天, 视觉加速至约30秒一圈以便观察)
  sunMesh.rotation.y += 0.2 * delta;

  // 小行星带旋转
  const asteroidBelt = (window as any)._asteroidBelt as THREE.Points;
  const asteroidBeltSpeed = (window as any)._asteroidBeltSpeed as number;
  if (asteroidBelt) {
    asteroidBelt.rotation.y += asteroidBeltSpeed * delta;
  }

  // 更新行星位置
  bodies.forEach((body, i) => {
    body.angle += body.orbitSpeed * delta;
    body.mesh.position.x = Math.cos(body.angle) * body.distance;
    body.mesh.position.z = Math.sin(body.angle) * body.distance;

    // 自转（使用真实相对速率）
    const data = celestialData[i];
    body.mesh.rotation.y += data.rotationSpeed * delta;

    // 地球云层旋转
    if ((body.mesh as any)._cloudMesh) {
      (body.mesh as any)._cloudMesh.rotation.y += 0.003 * delta;
    }

    // 更新卫星
    body.moons.forEach((moon) => {
      moon.angle += moon.orbitSpeed * delta;
      moon.mesh.position.x = Math.cos(moon.angle) * moon.distance;
      moon.mesh.position.z = Math.sin(moon.angle) * moon.distance;
    });
  });

  // 聚焦动画
  if (isFocusing && focusTarget) {
    const targetWorldPos = new THREE.Vector3();
    focusTarget.getWorldPosition(targetWorldPos);

    const desiredCamPos = targetWorldPos.clone().add(focusOffset);
    camera.position.lerp(desiredCamPos, 0.03);
    controls.target.lerp(targetWorldPos, 0.03);
  }

  // 小行星撞击特效更新
  updateAsteroidImpacts(delta);

  // 相机震动效果
  const shakeOffset = getCameraShakeOffset(delta);
  if (shakeOffset.lengthSq() > 0) {
    camera.position.add(shakeOffset);
  }

  controls.update();
  updateLabels();
  renderer.render(scene, camera);
}

// 窗口大小调整
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

animate();
