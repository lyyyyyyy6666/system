/*!
 * shelfmap-layout.js —— 驿站平面图布局（坐标逐个红框实测）
 * ---------------------------------------------------------------------------
 * 底图：static/img/station-map.webp（1256 x 1610 像素的官方平面图）
 * 换算：x * 0.54140、y * 0.52795 → 680 x 850 视图坐标系，与 viewBox 完全对齐。
 *
 * 全部坐标以「红框左上角 + 尺寸」给出，均来自对底图逐框像素扫描：
 *   单号小框 ≈ 15.7 x 16.9（像素 29 x 32）
 *   大框     ≈ 33.5 x 16.9（像素 62 x 32）
 * 底图模式下组件只在原图上叠「占用色 / 定位高亮 / 路线」，
 * 不会重画或改动地图结构；BASE_IMAGE 置空才回退为纯 SVG 绘制。
 *
 * 编号编排（与原图一致，共 1~281 连续）：
 *   顶部  266~281 十六个大框
 *         每列下方再挂 4 个号（256~254 / 255~253 式的左右成对标签），
 *         其中 224 / 219~216 / 197 / 103 / 96 等只有单号
 *   右上  165 单格 + 160~164 竖列
 *   中部  121~142 / 129~114 / 113~96 | 104/95 | 87~72 | 57~77 | 64~65 | 58/52
 *   东墙  47~51、38~46 贴墙竖排
 *   西侧  257~261 横排、262~265 贴墙竖排、301~303 柜台、500 大件
 *   斜排  138~136（柜台斜墙内侧）、8~3（底斜墙内侧）
 */
(function (global) {
  'use strict';

  var BASE_IMAGE = 'static/img/station-map.webp';
  var BASE_ASPECT = 1610 / 1256;

  var W = 680, H = 850;

  /* ================= 一、外轮廓（底图模式只用于寻路障碍） ================= */
  var OUTER = [
    [50, 62], [655, 62],
    [655, 250], [655, 318],            /* ③ 门洞：右墙 y=250~318 的缺口 */
    [655, 818], [560, 818],
    [381, 653],                        /* 底斜墙（② 门位于此段） */
    [238, 802], [133, 802],
    [133, 448], [186, 444], [188, 396],
    [304, 396], [304, 300],
    [258, 300], [230, 396], [196, 396], [196, 420], [122, 424]
  ];
  var FLOORS = [];

  /* ================= 二、顶部 266~281（大框 62x32px） ================= */
  var TOP_HEAD = [266, 267, 268, 269, 270, 271, 272, 273, 274, 275, 276, 277, 278, 279, 280, 281];
  /* 顶部 16 个大框左沿：实测大框下沿与第一排标签同高，宽度约 31 */
  var TOP_HEAD_X = [33.6, 67.1, 103.8, 140.8, 178.7, 217.6, 257.7,
                    296.7, 325.9, 366.0, 407.7, 446.2, 481.8, 520.6, 561.9, 596.6];
  var TOP_HEAD_Y = 43.8, TOP_HEAD_W = 31.0, TOP_HEAD_H = 13.2;

  /* 标签格：单格 15.6 x 28.2，同一列左右两格紧贴共用中缝 */
  var TOP_CW = 15.6, TOP_ROW_H = 28.2, TOP_HALF = 15.6;
  var TOP_COLS = [60.8, 100.7, 140.2, 178.9, 218.2, 258.1, 297.0, 336.4,
                  376.0, 415.4, 455.1, 494.6, 533.8, 572.8, 603.1, 621.8];
  /* 实测竖线：每列三条（左格左沿 / 中缝 / 右格右沿），异形列单独修正 */
  var TOP_LX = [60.8, 100.7, 140.2, 178.9, 218.2, 258.1, 297.0, 336.4,
                376.0, 415.4, 455.1, 494.6, 533.8, 572.8, 603.1, 621.8];
  var TOP_RX = [76.9, 114.5, 154.3, 193.7, 232.4, 273.1, 311.8, 351.5,
                390.9, 430.8, 470.4, 509.4, 548.4, 587.8, 621.8, 637.8];
  /* 三排的顶边（实测横线 57.0 / 86.6 / 115.4，行高 28.2） */
  var TOP_ROWS_Y = [57.0, 86.6, 115.4];
  var TOP_Y4 = 146.2;     /* 第 4 排 */
  var TOP_Y5 = 176.3;     /* 第 5 排 */
  /* [第1排左, 第1排右, 第2排左, 第2排右] —— 每列一个标签框（实测 14 列） */
  var TOP_R12 = [
    [256, 254, 255, 253],   // 266 列
    [252, 250, 251, 249],   // 267
    [248, 246, 247, 245],   // 268
    [244, 241, 243, 240],   // 269
    [238, 235, 237, 234],   // 270
    [232, 229, 231, 228],   // 271
    [226, 223, 225, 222],   // 272
    [221, 218, 220, 217],   // 273
    [215, 211, 214, 210],   // 274
    [207, 203, 206, 202],   // 275
    [199, 195, 198, 194],   // 276
    [191, 188, 190, 187],   // 277
    [185, 180, 184, 179],   // 278
    [167, 162, 166, 161],   // 279
    [175, 170, 174, 169],   // 280
    [164, null, 163, null]  // 281（右侧 164~160 竖列由 TOPRIGHT 单独处理）
  ];
  /* 第 3 排：{col: 列号, r3:[左,右]} */
  var TOP_R34 = [
    { col: 3, r3: [242, 239] },
    { col: 4, r3: [236, 233] },
    { col: 5, r3: [230, 227] },
    { col: 6, r3: [224, 219] },
    { col: 7, r3: [216, 213] },
    { col: 8, r3: [209, 205] },
    { col: 9, r3: [201, 197] },
    { col: 10, r3: [193, 189] },
    { col: 11, r3: [186, 183] },
    { col: 12, r3: [178, 173] },
    { col: 13, r3: [168, null] }
  ];
  /* 第 4 排（y=146.2）：196/192 在第 9 列，182/177 在第 11 列，172/167 在第 12 列 */
  var TOP_R4 = [
    { col: 8, r4: [196, 192] },
    { col: 10, r4: [182, 177] },
    { col: 11, r4: [172, 167] },
    { col: 12, r4: [164, 163] }
  ];
  /* 第 5 排（y=176.3）：181 / 176 在第 11 列，171 / 166 在第 12 列 */
  var TOP_R5 = [
    { col: 10, r5: [181, 176] },
    { col: 11, r5: [171, 166] }
  ];
  /* 第 3 排的孤立单号格：212/208（第 7 列）、204/200（第 8 列） */
  var TOP_R3_EXTRA = [
    { col: 6, y: 146.2, r: [212, 208] },
    { col: 7, y: 146.2, r: [204, 200] }
  ];

  /* 右上 160~164 竖列（实测横线 57.0 / 86.6 / 115.4 / 146.2 / 176.3） */
  var TOPRIGHT_X = 621.5, TOPRIGHT_Y0 = 57.0, TOPRIGHT_DY = 29.8, TOPRIGHT_W = 15.2, TOPRIGHT_H = 28.2;
  var TOPRIGHT_NOS = [164, 163, 162, 161, 160];
  /* 165 单独一格（像素 1102,412） */
  var TOP_ONE = { no: 165, x: 596.6, y: 217.5, w: 15.0, h: 26.4 };

  /* ================= 三、中部货架网格（红线通道内） =================
   * 以下全部由底图粉线实测：横线 viewBox y = 290.9 / 323.4 / 354.0 / 384.0 /
   * 414.2 / 445.0 / 476.5（行距约 30.6），各列竖线 x 见注释。 */
  var CELL_W = 15.5, CELL_H = 28.0;   /* 像素宽 29、高 53 */

  var MID_Y0 = 291.0, MID_DY = 30.6;
  var MID_YS = [291.0, 323.4, 354.0, 384.0, 414.2, 445.0, 476.5];
  /* 左侧三组单号竖列（实测竖线 376.9 / 390.9 / 404.4 / 416.5）：
   *   135~133 最靠左、从第 3 行（354.0）起只有 3 格
   *   142~139 在中间列，从第 4 行（384.0）起
   *   132~129 紧贴 142 列右侧同列，也从第 4 行起（整列 h≈24.5，略窄） */
  var MID_LEFTS = [
    { x: 392.6, ys: [384.0, 414.2, 445.0, 476.5], nos: [142, 141, 140, 139], w: 11.0, h: 24.5 },
    { x: 404.4, ys: [384.0, 414.2, 445.0, 476.5], nos: [132, 131, 130, 129], w: 11.3, h: 24.5 }
  ];
  /* 双号列：{x, pairW, pairs:[[左,右], …]}
   * pairW 为该列单格宽度；128 列实测 14.4 / 112 列 14.9 / 94 列 13.4 / 78 列 13.9 / 64 列 17.0 */
  var MID_PAIRS = [
    { x: 416.3, lx: [416.3, 430.4], pairW: 13.7, pairs: [[128, 120], [127, 119], [126, 118], [125, 117], [124, 116], [123, 115], [122, 114], [121, 113]] },
    { x: 469.9, pairW: 14.4, pairs: [[112, 103], [111, 102], [110, 101], [109, 100], [108, 99], [107, 98], [106, 97], [105, 96]] },
    { x: 495.4, lx: [495.4, 509.5], pairW: 12.6, pairs: [[94, 86], [93, 85], [92, 84], [91, 83], [90, 82], [89, 81], [88, 80]] },
    { x: 546.5, lx: [546.5, 561.7], pairW: 14.0, pairs: [[78, 71], [77, 70], [76, 69], [75, 68], [74, 67], [73, 66], [72, 65]] },
    { x: 603.1, pairW: 12.6, pairs: [[64, 57], [63, 56], [62, 55], [61, 54], [60, 53]] }
  ];
  /* 135~133 单号竖列（最靠左，从第 3 行起只三格，整列略窄） */
  var MID_LONE = { x: 376.9, y0: 354.0, dy: 30.6, nos: [135, 134, 133], w: 12.2, h: 20.0 };
  /* 104 / 95 单格：分别位于 128 列与 112 列最下面一行的下一格 */
  var MID_LAST = [{ no: 104, x: 421.5, y: 507.0 }, { no: 95, x: 480.5, y: 507.0 }];

  /* 东墙内侧上排 51~47（贴在 64 列右侧的独立竖排，宽 13） */
  /* 东墙内侧上排 51~47（贴在 x=621.8 处，整列略窄） */
  var PILLAR_A_X = 621.0, PILLAR_A_Y0 = 302.0, PILLAR_A_DY = 30.4, PILLAR_A_W = 14.0, PILLAR_A_H = 24.5;
  var PILLAR_A_NOS = [51, 50, 49, 48, 47];
  /* 52 / 58 / 59 三个加粗红框：52 在 64 列最下面一行，58/59 在其下方并排 */
  var PILLAR_MARK = [
    { no: 52, x: 603.1, y: 445.0, w: 12.6, h: 27.0 },
    { no: 59, x: 571.4, y: 480.0, w: 13.0, h: 27.0 },
    { no: 58, x: 585.5, y: 480.0, w: 13.0, h: 27.0 }
  ];
  /* 东墙内侧下排 38~46（贴墙竖排 9 格） */
  var PILLAR_B_X = 621.0, PILLAR_B_Y0 = 541.1, PILLAR_B_DY = 31.2, PILLAR_B_W = 14.3, PILLAR_B_H = 28.0;
  var PILLAR_B_NOS = [46, 45, 44, 43, 42, 41, 40, 39, 38];
  var PILLAR_B_Y = [541.1, 569.0, 601.9, 633.5, 665.2, 697.0, 728.0, 758.4, 790.0];

  /* 中部下段两列（行距实测约 26.4，与上部网格不同）：
   *   13/18 列：13/18 → 9/14（5 行，x 565.2~587.1）
   *   27/36 列：27/36 → 19/28（9 行连续，x 587.1~603.4）
   *   38~46 由 PILLAR_B 负责 */
  var LOW_Y0 = 565.4, LOW_DY = 26.4;
  var LOW_COLS = [
    { x: 565.2, y0: 565.4, dy: 26.4, pairW: 11.0,
      rows: [[13, 18], [12, 17], [11, 16], [10, 15], [9, 14]],
      ys: [565.4, 592.6, 619.3, 644.9, 671.8] },
    { x: 587.1, y0: 541.1, dy: 26.4, pairW: 8.0,
      rows: [[27, 36], [26, 35], [25, 34], [24, 33], [23, 32],
             [22, 31], [21, 30], [20, 29], [19, 28]],
      ys: [541.1, 568.9, 600.5, 631.7, 662.6, 694.5, 725.7, 755.8, 787.4] }
  ];

  /* 柜台右侧 145~143 竖排（像素 x=632/669/697, y=618 起，行距 58） */
  var STAIR_NOS = [145, 144, 143];
  var STAIR_X = 371.4, STAIR_Y0 = 326.2, STAIR_DY = 30.6, STAIR_W = 13.0, STAIR_H = 17.0;

  /* 左上贴墙 265~262（像素 x=63, y=145/211/277/343） */
  var LEFT_COL_NOS = [265, 264, 263, 262];
  var LEFT_COL_X = 34.1, LEFT_COL_Y0 = 76.6, LEFT_COL_DY = 34.8, LEFT_COL_W = 15.2, LEFT_COL_H = 17.0;

  /* 西侧横排 257~261（像素 x=154 起，宽 66） */
  var BOTTOM_NOS = [261, 260, 259, 258, 257];
  var BOTTOM_X0 = 83.4, BOTTOM_DX = 35.6, BOTTOM_Y = 356.5, BOTTOM_W = 33.5, BOTTOM_H = 17.4;

  /* 斜墙内侧 138~136（像素依次 524/560/596，向右下 -45°） */
  var DIAG_NOS = [138, 137, 136];
  var DIAG_START = { x: 344.3, y: 652.5 };     // 138 的左上角
  var DIAG_DX = 19.5, DIAG_DY = -19.5, DIAG_W = 15.2, DIAG_H = 16.4, DIAG_ANG = -45;

  /* 底斜墙内侧 8~3（沿 −45° 斜排；框中心步进实测约 28，左上→右下） */
  var DIAG2_NOS = [8, 7, 6, 5, 4, 3];
  var DIAG2_START = { x: 433.5, y: 681.0 };    // 8 号框中心
  var DIAG2_DX = 21.0, DIAG2_DY = 21.0, DIAG2_W = 24.0, DIAG2_H = 12.0, DIAG2_ANG = -45;
  /* 37 单格：像素 1056,1497（斜排道路内侧，单独一格） */
  var D37 = { no: 37, x: 571.7, y: 783.7, w: 15.7, h: 17.2 };

  /* ================= 六、其他固定件 ================= */
  var MISC = [
    { no: '302', x: 76.6, y: 373.3, w: 34.3, h: 17.4, desc: '柜台 302' },
    { no: '301', x: 112.3, y: 373.3, w: 34.3, h: 17.4, desc: '柜台 301' },
    { no: '303', x: 114.0, y: 415.7, w: 34.3, h: 17.4, desc: '柜台 303' },
    { no: '500', x: 598.6, y: 210.0, w: 14.0, h: 40.0, desc: '大件区（500 号）' }
  ];

  var GATES = [
    { name: '①', x: 415, y: 770, ang: -30 },
    { name: '②', x: 330, y: 700, ang: -30 },
    { name: '③', x: 654, y: 288, ang: 0 }
  ];
  var DESK = { x: 252, y: 500, w: 112, h: 18 };
  var MACHINE = { x: 372, y: 600, r: 18 };
  var PRINTER = { x: 386, y: 640, w: 34, h: 16 };

  global.ShelfLayout = {
    BASE_IMAGE: BASE_IMAGE, BASE_ASPECT: BASE_ASPECT,
    W: W, H: H, OUTER: OUTER, FLOORS: FLOORS,
    TOP_COLS: TOP_COLS, TOP_HEAD: TOP_HEAD, TOP_HEAD_X: TOP_HEAD_X,
    TOP_HEAD_Y: TOP_HEAD_Y, TOP_HEAD_W: TOP_HEAD_W, TOP_HEAD_H: TOP_HEAD_H,
    TOP_CW: TOP_CW, TOP_ROW_H: TOP_ROW_H, TOP_HALF: TOP_HALF,
    TOP_ROWS_Y: TOP_ROWS_Y, TOP_R12: TOP_R12, TOP_R34: TOP_R34,
    TOP_R4: TOP_R4, TOP_R5: TOP_R5, TOP_R3_EXTRA: TOP_R3_EXTRA, TOP_Y4: TOP_Y4, TOP_Y5: TOP_Y5,
    TOPRIGHT_X: TOPRIGHT_X, TOPRIGHT_Y0: TOPRIGHT_Y0, TOPRIGHT_DY: TOPRIGHT_DY,
    TOPRIGHT_W: TOPRIGHT_W, TOPRIGHT_H: TOPRIGHT_H, TOPRIGHT_NOS: TOPRIGHT_NOS, TOP_ONE: TOP_ONE,
    CELL_W: CELL_W, CELL_H: CELL_H, TOP_LX: TOP_LX, TOP_RX: TOP_RX, D37: D37,
    MID_Y0: MID_Y0, MID_DY: MID_DY, MID_YS: MID_YS, MID_LEFTS: MID_LEFTS, MID_PAIRS: MID_PAIRS,
    MID_LONE: MID_LONE, MID_LAST: MID_LAST,
    PILLAR_A_X: PILLAR_A_X, PILLAR_A_Y0: PILLAR_A_Y0, PILLAR_A_DY: PILLAR_A_DY,
    PILLAR_A_W: PILLAR_A_W, PILLAR_A_H: PILLAR_A_H,
    PILLAR_A_NOS: PILLAR_A_NOS, PILLAR_B_X: PILLAR_B_X, PILLAR_B_Y0: PILLAR_B_Y0,
    PILLAR_B_NOS: PILLAR_B_NOS, PILLAR_B_DY: PILLAR_B_DY,
    PILLAR_B_W: PILLAR_B_W, PILLAR_B_H: PILLAR_B_H, PILLAR_B_Y: PILLAR_B_Y, PILLAR_MARK: PILLAR_MARK,
    LOW_Y0: LOW_Y0, LOW_DY: LOW_DY, LOW_COLS: LOW_COLS,
    STAIR_NOS: STAIR_NOS, STAIR_X: STAIR_X, STAIR_Y0: STAIR_Y0, STAIR_DY: STAIR_DY, STAIR_W: STAIR_W, STAIR_H: STAIR_H,
    LEFT_COL_NOS: LEFT_COL_NOS, LEFT_COL_X: LEFT_COL_X, LEFT_COL_Y0: LEFT_COL_Y0,
    LEFT_COL_DY: LEFT_COL_DY, LEFT_COL_W: LEFT_COL_W, LEFT_COL_H: LEFT_COL_H,
    BOTTOM_NOS: BOTTOM_NOS, BOTTOM_X0: BOTTOM_X0, BOTTOM_DX: BOTTOM_DX,
    BOTTOM_Y: BOTTOM_Y, BOTTOM_W: BOTTOM_W, BOTTOM_H: BOTTOM_H,
    DIAG_NOS: DIAG_NOS, DIAG_START: DIAG_START, DIAG_DX: DIAG_DX, DIAG_DY: DIAG_DY,
    DIAG_W: DIAG_W, DIAG_H: DIAG_H, DIAG_ANG: DIAG_ANG,
    DIAG2_NOS: DIAG2_NOS, DIAG2_START: DIAG2_START, DIAG2_DX: DIAG2_DX, DIAG2_DY: DIAG2_DY,
    DIAG2_W: DIAG2_W, DIAG2_H: DIAG2_H, DIAG2_ANG: DIAG2_ANG,
    MISC: MISC, GATES: GATES, DESK: DESK, MACHINE: MACHINE, PRINTER: PRINTER
  };
})(window);
