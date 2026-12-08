// Player-name pool for simulated opponents at an Asian live festival (Incheon).
// Mix: ~50% Korean, ~18% Chinese (mainland/HK/TW/SG spellings), ~12% Japanese,
// ~12% Western, ~8% South-East Asian. Names are shown "Given Family" like most
// tournament reporting. randomName() never repeats a name within one `used` set.

const POOLS = [
  {
    weight: 50,
    countries: ['KR'],
    family: ['Kim', 'Lee', 'Park', 'Choi', 'Jung', 'Kang', 'Cho', 'Yoon', 'Jang', 'Lim', 'Han', 'Oh', 'Seo', 'Shin',
      'Kwon', 'Hwang', 'Ahn', 'Song', 'Yoo', 'Hong', 'Jeon', 'Ko', 'Moon', 'Yang', 'Son', 'Bae', 'Baek', 'Heo', 'Nam', 'Noh'],
    given: ['Minjun', 'Seojun', 'Doyun', 'Yejun', 'Siwoo', 'Hajun', 'Jiho', 'Juwon', 'Jihoon', 'Hyunwoo', 'Junseo',
      'Donghyun', 'Sungmin', 'Jaehyun', 'Taeyang', 'Seungho', 'Youngjae', 'Jinwoo', 'Kyungsoo', 'Sangwoo', 'Wonjae',
      'Hyunjin', 'Seoyeon', 'Jiwoo', 'Seoyun', 'Jimin', 'Soyeon', 'Hayoon', 'Eunji', 'Minji', 'Yuna', 'Sumin', 'Jieun',
      'Dahye', 'Hyejin', 'Seungmin', 'Daeho', 'Kihoon', 'Byungho', 'Joonho', 'Taehoon', 'Minseok', 'Changmin', 'Woojin'],
  },
  {
    weight: 18,
    countries: ['CN', 'CN', 'CN', 'HK', 'TW', 'SG'],
    family: ['Wang', 'Li', 'Zhang', 'Liu', 'Chen', 'Yang', 'Huang', 'Zhao', 'Wu', 'Zhou', 'Xu', 'Sun', 'Ma', 'Zhu', 'Hu',
      'Guo', 'He', 'Lin', 'Luo', 'Gao', 'Tan', 'Wong', 'Chan', 'Leung', 'Cheung', 'Ng', 'Lau', 'Tsai', 'Hsu', 'Lam'],
    given: ['Wei', 'Jie', 'Hao', 'Yu', 'Lei', 'Tao', 'Ming', 'Jun', 'Bo', 'Peng', 'Xin', 'Zhiwei', 'Haoran', 'Yifan',
      'Zihao', 'Junjie', 'Tianyu', 'Kai', 'Long', 'Feng', 'Yan', 'Jing', 'Mei', 'Xiaoyu', 'Ling', 'Hui', 'Kelvin', 'Ivan',
      'Danny', 'Raymond', 'Vincent', 'Jacky', 'Wilson', 'Eric'],
  },
  {
    weight: 12,
    countries: ['JP'],
    family: ['Sato', 'Suzuki', 'Takahashi', 'Tanaka', 'Watanabe', 'Ito', 'Yamamoto', 'Nakamura', 'Kobayashi', 'Kato',
      'Yoshida', 'Yamada', 'Sasaki', 'Matsumoto', 'Inoue', 'Kimura', 'Hayashi', 'Shimizu', 'Mori', 'Abe', 'Ikeda',
      'Hashimoto', 'Ishikawa', 'Ogawa', 'Okada', 'Fujita', 'Nishimura'],
    given: ['Haruto', 'Ren', 'Yuto', 'Sota', 'Riku', 'Kaito', 'Takumi', 'Daiki', 'Kenta', 'Shota', 'Yuki', 'Hiroshi',
      'Takeshi', 'Kazuki', 'Naoki', 'Ryota', 'Sho', 'Kenji', 'Yui', 'Aoi', 'Sakura', 'Hina', 'Mei', 'Rin', 'Akira',
      'Masato', 'Tomoya', 'Koji'],
  },
  {
    weight: 12,
    countries: ['US', 'GB', 'AU', 'CA', 'DE', 'FR', 'NL', 'SE', 'IE', 'NZ'],
    family: ['Smith', 'Johnson', 'Brown', 'Miller', 'Davis', 'Wilson', 'Anderson', 'Taylor', 'Thomas', 'Moore', 'Martin',
      'Clark', 'Walker', 'Young', 'King', 'Wright', 'Scott', 'Green', 'Baker', 'Hall', 'Murphy', 'Kelly', 'Muller',
      'Schmidt', 'Dubois', 'Bakker', 'Johansson', 'Fischer', 'Rossi', 'Novak'],
    given: ['Mike', 'John', 'David', 'Chris', 'Daniel', 'James', 'Ryan', 'Alex', 'Tom', 'Ben', 'Sam', 'Nick', 'Mark',
      'Paul', 'Kevin', 'Brian', 'Jason', 'Anna', 'Sarah', 'Emma', 'Laura', 'Kate', 'Max', 'Lukas', 'Felix', 'Pierre',
      'Marco', 'Andrea', 'Erik', 'Liam'],
  },
  {
    weight: 8,
    countries: ['VN', 'TH', 'PH', 'MY'],
    family: ['Nguyen', 'Tran', 'Le', 'Pham', 'Hoang', 'Santos', 'Reyes', 'Cruz', 'Bautista', 'Garcia', 'Srisuk',
      'Wongsawat', 'Chaiyaporn', 'Abdullah', 'Rahman', 'Tan'],
    given: ['Minh', 'Duc', 'Anh', 'Hung', 'Tuan', 'Linh', 'Quang', 'Thanh', 'Jose', 'Paolo', 'Carlo', 'Miguel',
      'Somchai', 'Niran', 'Arthit', 'Hafiz', 'Aziz', 'Farah'],
  },
];
const TOTAL_WEIGHT = POOLS.reduce((a, p) => a + p.weight, 0);

/** Number of distinct names the pool can produce. */
export const NAME_POOL_SIZE = POOLS.reduce((a, p) => a + p.family.length * p.given.length, 0);

/**
 * A realistic random name. `used` (a Set) prevents repeats; it is updated.
 * @returns {{ name: string, country: string }}
 */
export function randomName(rng, used = null) {
  for (let attempt = 0; attempt < 50; attempt++) {
    let x = rng.next() * TOTAL_WEIGHT;
    let pool = POOLS[POOLS.length - 1];
    for (const p of POOLS) { if ((x -= p.weight) < 0) { pool = p; break; } }
    const name = `${rng.pick(pool.given)} ${rng.pick(pool.family)}`;
    if (!used || !used.has(name)) {
      if (used) used.add(name);
      return { name, country: rng.pick(pool.countries) };
    }
  }
  // Pool exhausted for this rng path: disambiguate with a suffix.
  const base = `${rng.pick(POOLS[0].given)} ${rng.pick(POOLS[0].family)}`;
  let n = 2;
  while (used && used.has(`${base} ${n}`)) n++;
  const name = `${base} ${n}`;
  if (used) used.add(name);
  return { name, country: 'KR' };
}
