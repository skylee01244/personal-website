// These are characters in our fictional cast. A unisex name can have either
// look. The assignments apply only to bots, never to a player's display name.
// [country, male characters, female characters]
const lineups = [
  ['KR', 'Seo-jun Do-yun Si-woo Jae-min Hyun-woo Ji-hoon Sun-woo Tae-oh Joon-seo Min-seok Jae-won Jun-ho Hyeon-jin',
    'Min-ji Ha-neul Ji-won Ye-rin Eun-chae Na-ri Su-bin Hye-jin Bo-ra Yu-jin Soo-ah Chae-rin Seo-yeon So-ra Da-eun'],
  ['JP', 'Haruto Kaito Sōta Daichi Itsuki Kōhei Kazuki Riku Ryota Takumi Tsubasa',
    'Akari Sakura Hinata Yuzuki Yui Aoi Haruka Ayaka Shiori Natsuki Koharu Nanami Hikari'],
  ['CN', 'Zihao Minghao Wenjie Haoran Tianyu Yuchen Jiahao Zhiwei Yifan Jianwei Qinghe',
    'Xiaoyu Yuting Xinyi Meilin Ruoxi Zihan Jingyi Xiaohan Lihua Chenxi Yuxuan Xinyue Ziqi'],
  ['TW', 'Wei-Chen', 'Yu-Hsuan Chia-Lin I-Ting'],
  ['HK', 'Chun-Kit Wai-Lun', 'Ka-Yan Wing-Yee'],
  ['VN', 'Quang Bảo Duy', 'Linh Minh-Anh Ngọc'],
  ['TH', 'Niran Chai Narin', 'Ploy Mali Kanya'],
  ['IN', 'Ishaan Rohan Vihaan', 'Kavya Ananya Diya'],
  ['PH', 'Paolo', 'Luningning Tala Amihan'],
  ['ID', 'Bima Aditya', 'Putri Sari'],
  ['BR', 'Thiago Caio', 'Luzia Iara'],
  ['MX', 'Mateo Gael', 'Ximena Lucía'],
  ['AR', 'Valentín', 'Milagros'],
  ['TR', 'Deniz Arda', 'Ece Leyla'],
  ['EG', 'Youssef Karim', 'Nour Salma'],
  ['NG', 'Chidi Kelechi', 'Amara Temi'],
  ['KE', 'Amani Baraka', 'Njeri Wanjiku'],
  ['ZA', 'Thabo', 'Zola'],
  ['FR', 'Bastien Rémi', 'Élodie Maëlle'],
  ['IT', 'Lorenzo Enzo', 'Giulia Chiara'],
  ['SE', 'Sören Nils', 'Linnéa Freja'],
  ['PL', 'Łukasz', 'Zofia'],
  ['ES', 'Javier Iker', 'Inés Alba'],
  ['IE', 'Cian Ronan', 'Aoife Niamh'],
  ['AU', 'Lachie Banjo', 'Matilda Indie'],
  ['US', 'Jackson Avery', 'Marlowe Sienna'],
  ['CA', 'Jasper', 'Amélie'],
  ['GB', 'Otis Alfie', 'Imogen Pippa'],
];

const handles = 'RiverRat SeoulRoll LateReg TaroTilt PocketFox SlowBrew NoKicker KoiFlush AcePilot LowOrbit Turnip GGatsby SnapCall MochiBB OddDuck ColdDeck';
export const PRACTICE_NAMES = [];
const faces = new Map();
for (const [country, men, women] of lineups) {
  for (const [face, names] of [['male', men], ['female', women]]) {
    for (const name of names.split(' ')) {
      faces.set(name, face);
      PRACTICE_NAMES.push({ name, country });
    }
  }
}
for (const name of handles.split(' ')) PRACTICE_NAMES.push({ name, country: null });

// Extra given names in authored drills and the festival's full-name generator.
const supportingCast = {
  male: [
    'Haru Ren Matteo Ari',
    'Minjun Seojun Doyun Yejun Siwoo Hajun Jiho Juwon Jihoon Hyunwoo Junseo Donghyun Sungmin Jaehyun Taeyang Seungho Youngjae Jinwoo Kyungsoo Sangwoo Wonjae Hyunjin Seungmin Daeho Kihoon Byungho Joonho Taehoon Minseok Changmin Woojin',
    'Wei Jie Hao Yu Lei Tao Ming Jun Bo Peng Junjie Kai Long Feng Kelvin Ivan Danny Raymond Vincent Jacky Wilson Eric',
    'Yuto Sota Daiki Kenta Shota Hiroshi Takeshi Naoki Sho Kenji Akira Masato Tomoya Koji',
    'Mike John David Chris Daniel James Ryan Alex Tom Ben Sam Nick Mark Paul Kevin Brian Jason Max Lukas Felix Pierre Marco Erik Liam',
    'Minh Duc Hung Tuan Thanh Jose Carlo Miguel Somchai Arthit Hafiz Aziz',
  ],
  female: [
    'Zara Sora Elena Yuki',
    'Seoyeon Jiwoo Seoyun Jimin Soyeon Hayoon Eunji Minji Yuna Sumin Jieun Dahye Hyejin',
    'Xin Yan Jing Mei Ling Hui Hina Rin',
    'Anna Sarah Emma Laura Kate Andrea Anh Farah',
  ],
};
for (const [face, groups] of Object.entries(supportingCast)) {
  for (const name of groups.join(' ').split(' ')) faces.set(name, face);
}

export function botFace(name) {
  return typeof name === 'string' ? faces.get(name.split(' ', 1)[0]) : undefined;
}
