/*!
 * shelfmap-layout.js —— 驿站平面图布局（严格照用户提供的设计图录入）
 * ---------------------------------------------------------------------------
 * 坐标系 680 x 850，与设计图（ref680.png）像素一一对应，不做任何缩放。
 * 墙线、门洞、货架列位置均由该图逐像素量取。
 *
 * 【顶部 266~281 共 16 列】每列两个并排标签，每个标签上下叠一对号：
 *   第1排(双) / 第2排(双) / 第3排(双，图上偏里) / 第4排(双，更靠里)
 *
 * 【东侧中部】143/132 一列、135~133 一列、128/120 组、111/103 组、
 *   94/86 组、78/71 组、64/57 单号列、144~159 最左竖排。
 * 【东侧下部】13~9、18~14、27~19、36~28 四列 + 贴墙 46~38。
 * 【其他】262~265 贴西墙、261~257 西侧横排、301~303 柜台、500 大件区、
 *   138~133 斜墙内侧斜排、8~3 底斜墙斜排。
 *
 * 【三个门】③ 右墙 y=249~318 缺口；② (352,662)；① (452,745)。
 */
(function (global) {
  'use strict';

  var W = 680, H = 850;

  /* ---------------- 一、外轮廓 ---------------- */
  var OUTER = [
    [51, 63], [621, 63],
    [621, 249], [621, 318],
    [621, 822], [517, 822],
    [345, 657],
    [196, 790], [111, 790],
    [111, 475], [196, 475], [196, 411], [285, 411],
    [285, 300], [233, 300], [233, 411], [178, 411], [178, 443], [111, 443]
  ];
  var FLOORS = [
    [[58, 300], [233, 300], [233, 411], [178, 411], [178, 443], [111, 443], [111, 475], [58, 475]]
  ];

  /* ---------------- 二、顶部 16 列 ---------------- */
  var TOP_COLS = [63, 96, 129, 162, 195, 228, 261, 294, 327, 360, 393, 426, 459, 492, 525, 558];
  var TOP_HEAD = [266, 267, 268, 269, 270, 271, 272, 273, 274, 275, 276, 277, 278, 279, 280, 281];
  var TOP_CW = 30, TOP_ROW_H = 19;
  var TOP_ROWS_Y = [78, 100, 145, 168];
  var TOP_HEAD_Y = 44;

  /* [第1排左, 第1排右, 第2排左, 第2排右] ——表头两排，每列一个双号标签 */
  var TOP_R12 = [
    [254, 250, 253, 249],   // 266
    [252, 248, 251, 247],   // 267
    [246, 244, 245, 243],   // 268
    [241, 238, 240, 237],   // 269
    [235, 232, 234, 231],   // 270
    [229, 227, 228, 225],   // 271
    [226, 223, 222, 220],   // 272
    [221, 218, 217, 214],   // 273
    [215, 212, 210, 208],   // 274
    [211, 208, 204, 202],   // 275
    [207, 203, 198, 194],   // 276
    [200, 198, 199, 197],   // 277
    [195, 193, 194, 190],   // 278
    [190, 188, 187, 184],   // 279
    [184, 180, 180, 176],   // 280
    [179, 170, 174, 167]    // 281
  ];
  /* 第 3、4 排：偏里的零散双号，按列号与左右摆放 */
  var TOP_R34 = [
    { col: 2, r3: [242, 239], r4: null },
    { col: 3, r3: [236, 233], r4: null },
    { col: 4, r3: [231, 227], r4: [230, 226] },
    { col: 5, r3: [224, 219], r4: null },
    { col: 6, r3: [216, 213], r4: [212, 208] },
    { col: 7, r3: [209, 205], r4: [204, 200] },
    { col: 8, r3: [206, 201], r4: [198, 192] },
    { col: 9, r3: [197, 193], r4: [196, null] },
    { col: 10, r3: [191, 186], r4: [189, null] },
    { col: 11, r3: [185, 183], r4: [182, 181] },
    { col: 12, r3: [178, 173], r4: null },
    { col: 13, r3: [172, 171], r4: [168, 177] },
    { col: 14, r3: [175, 169], r4: null }
  ];

  /* 右上 164~160 一列 */
  var TOPRIGHT_X = 578, TOPRIGHT_Y0 = 88, TOPRIGHT_DY = 21, TOPRIGHT_W = 24, TOPRIGHT_H = 18;
  var TOPRIGHT_NOS = [165, 164, 166, 163, 162, 161, 160];

  /* ---------------- 三、东侧中部 ---------------- */
  var EAST_Y0 = 306, EAST_DY = 22, EAST_CH = 19, EAST_CW = 12;
  var EAST_COLS = [
    /* 红线通道左侧：159~128 一长列（每行两个号），起点 470 */
    { x: 172, y0: 470, rows: [[159, 158], [157, 156], [155, 154], [153, 152], [151, 150], [149, 148], [147, 146], [145, 144], [143, 142], [141, 140], [139, 138], [137, 136], [135, 134], [133, 132], [131, 130], [129, 128]] },
    /* 第一条红线与第二条红线之间 */
    { x: 404, rows: [[128, 120], [127, 119], [126, 118], [125, 117], [124, 116], [123, 115], [122, 114], [121, 113]] },
    { x: 438, rows: [[111, 103], [110, 102], [109, 101], [108, 100], [107, 99], [106, 98], [105, 97]] },
    /* 第二条红线与第三条红线之间 */
    { x: 475, rows: [[94, 86], [93, 85], [92, 84], [91, 83], [90, 82], [89, 81], [88, 80], [87, 79], [73, 66], [72, 65]] },
    { x: 510, rows: [[78, 71], [77, 70], [76, 69], [75, 68], [74, 67]] },
    /* 第三条红线右侧：64~47 两列并排 */
    { x: 547, rows: [[64, 57], [63, 56], [62, 55], [61, 54], [60, 53], [59, 52], [58, null]] }
  ];
  var EAST_SINGLE_MID = [
    { no: 104, no2: 95, x: 438, y: 520, w: 12, h: 19 },
    { no: 96, no2: null, x: 438, y: 543, w: 12, h: 19 }
  ];

  /* 东侧中部另附几个单格（图上零散小标签） */
  var EAST_ODD = [
    { no: 112, x: 342, y: 452, w: 12, h: 19 },
    { no: 97, x: 429, y: 474, w: 12, h: 19 },
    { no: 1, x: 510, y: 552, w: 12, h: 19 },
    { no: 2, x: 534, y: 552, w: 12, h: 19 }
  ];

  /* ---------------- 四、东侧下部 ---------------- */
  var EAST_LOW_Y0 = 612, EAST_LOW_DY = 24;
  var EAST_LOW = [
    { x: 510, rows: [[13, null], [12, null], [11, null], [10, null], [9, null]] },
    { x: 534, rows: [[18, null], [17, null], [16, null], [15, null], [14, null]] },
    { x: 560, rows: [[27, null], [26, null], [25, null], [24, null], [23, null], [22, null], [21, null], [20, null], [19, null]] },
    { x: 590, rows: [[36, null], [35, null], [34, null], [33, null], [32, null], [31, null], [30, null], [29, null], [28, null], [37, null]] }
  ];

  /* ---------------- 五、贴墙竖排 ---------------- */
  var PILLAR_X = 580, PILLAR_Y0 = 296, PILLAR_DY = 42, PILLAR_W = 26, PILLAR_H = 38;
  var PILLAR_A_NOS = [51, 50, 49, 48, 47];
  var PILLAR_B_DY = 24;
  var PILLAR_B_X = 606, PILLAR_B_Y0 = 612;
  var PILLAR_B_NOS = [38, 39, 40, 41, 42, 46, 47, 48, 49, 50, 54, 56, 59, 60];

  /* 中部柜台区右侧竖排 45/44/43（图上 302/301 右上方那一截） */
  var STAIR_NOS = [45, 44, 43];
  var STAIR_X = 262, STAIR_Y0 = 306, STAIR_DY = 26, STAIR_W = 24, STAIR_H = 19;

  var LEFT_COL_NOS = [265, 264, 263, 262];
  var LEFT_COL_X = 22, LEFT_COL_Y0 = 96, LEFT_COL_DY = 44, LEFT_COL_W = 26, LEFT_COL_H = 18;

  var BOTTOM_NOS = [261, 260, 259, 258, 257];
  var BOTTOM_EXTRA = [255, 256];
  var BOTTOM_X0 = 66, BOTTOM_DX = 34, BOTTOM_Y = 274, BOTTOM_W = 32, BOTTOM_H = 18;

  var DIAG_NOS = [138, 137, 136, 135, 134, 133];
  var DIAG_X0 = 300, DIAG_Y0 = 470, DIAG_DX = 15, DIAG_DY = 21, DIAG_W = 13, DIAG_H = 19;

  var DIAG2_NOS = [8, 7, 6, 5, 4, 3];
  var DIAG2_X0 = 366, DIAG2_Y0 = 758, DIAG2_DX = 26, DIAG2_DY = -26, DIAG2_W = 12, DIAG2_H = 17;

  /* ---------------- 六、其他固定件 ---------------- */
  var MISC = [
    { no: '301', x: 205, y: 396, w: 26, h: 20, desc: '中部柜台区 301' },
    { no: '302', x: 178, y: 378, w: 26, h: 20, desc: '中部柜台区 302' },
    { no: '303', x: 176, y: 432, w: 26, h: 20, desc: '中部柜台区 303' },
    { no: "500", x: 610, y: 196, w: 28, h: 100, desc: '大件区（500 号）' }
  ];

  var GATES = [
    { name: '①', x: 452, y: 745, ang: -45 },
    { name: '②', x: 352, y: 662, ang: -45 },
    { name: '③', x: 618, y: 284, ang: 0 }
  ];
  var DESK = { x: 258, y: 452, w: 112, h: 24 };
  var MACHINE = { x: 300, y: 526, r: 18 };
  var PRINTER = { x: 386, y: 640, w: 34, h: 16 };

  global.ShelfLayout = {
    W: W, H: H, OUTER: OUTER, FLOORS: FLOORS,
    TOP_COLS: TOP_COLS, TOP_HEAD: TOP_HEAD, TOP_CW: TOP_CW, TOP_ROW_H: TOP_ROW_H,
    TOP_ROWS_Y: TOP_ROWS_Y, TOP_HEAD_Y: TOP_HEAD_Y,
    TOP_R12: TOP_R12, TOP_R34: TOP_R34,
    TOPRIGHT_X: TOPRIGHT_X, TOPRIGHT_Y0: TOPRIGHT_Y0, TOPRIGHT_DY: TOPRIGHT_DY,
    TOPRIGHT_W: TOPRIGHT_W, TOPRIGHT_H: TOPRIGHT_H, TOPRIGHT_NOS: TOPRIGHT_NOS,
    EAST_Y0: EAST_Y0, EAST_DY: EAST_DY, EAST_CH: EAST_CH, EAST_CW: EAST_CW,
    EAST_COLS: EAST_COLS, EAST_SINGLE_MID: EAST_SINGLE_MID, EAST_ODD: EAST_ODD,
    EAST_LOW: EAST_LOW, EAST_LOW_Y0: EAST_LOW_Y0, EAST_LOW_DY: EAST_LOW_DY,
    PILLAR_X: PILLAR_X, PILLAR_Y0: PILLAR_Y0, PILLAR_DY: PILLAR_DY, PILLAR_W: PILLAR_W, PILLAR_H: PILLAR_H,
    PILLAR_A_NOS: PILLAR_A_NOS, PILLAR_B_X: PILLAR_B_X, PILLAR_B_Y0: PILLAR_B_Y0,
    PILLAR_B_NOS: PILLAR_B_NOS, PILLAR_B_DY: PILLAR_B_DY,
    STAIR_NOS: STAIR_NOS, STAIR_X: STAIR_X, STAIR_Y0: STAIR_Y0, STAIR_DY: STAIR_DY, STAIR_W: STAIR_W, STAIR_H: STAIR_H,
    LEFT_COL_NOS: LEFT_COL_NOS, LEFT_COL_X: LEFT_COL_X, LEFT_COL_Y0: LEFT_COL_Y0,
    LEFT_COL_DY: LEFT_COL_DY, LEFT_COL_W: LEFT_COL_W, LEFT_COL_H: LEFT_COL_H,
    BOTTOM_NOS: BOTTOM_NOS, BOTTOM_EXTRA: BOTTOM_EXTRA, BOTTOM_X0: BOTTOM_X0, BOTTOM_DX: BOTTOM_DX,
    BOTTOM_Y: BOTTOM_Y, BOTTOM_W: BOTTOM_W, BOTTOM_H: BOTTOM_H,
    DIAG_NOS: DIAG_NOS, DIAG_X0: DIAG_X0, DIAG_Y0: DIAG_Y0, DIAG_DX: DIAG_DX, DIAG_DY: DIAG_DY,
    DIAG_W: DIAG_W, DIAG_H: DIAG_H,
    DIAG2_NOS: DIAG2_NOS, DIAG2_X0: DIAG2_X0, DIAG2_Y0: DIAG2_Y0,
    DIAG2_DX: DIAG2_DX, DIAG2_DY: DIAG2_DY, DIAG2_W: DIAG2_W, DIAG2_H: DIAG2_H,
    MISC: MISC, GATES: GATES, DESK: DESK, MACHINE: MACHINE, PRINTER: PRINTER
  };
})(window);
