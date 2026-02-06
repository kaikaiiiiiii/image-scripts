const fs = require('fs');
const { parse } = require('papaparse');
const { createCanvas } = require('canvas');

// 图像画布配置
const width = 800;
const height = 600;
const padding = 60;

// 创建 canvas 实例
const canvas = createCanvas(width, height);
const ctx = canvas.getContext('2d');

// 从 CSV 文件读取数据（同步方式）
// const csvText = fs.readFileSync('boss.txt', 'utf8');
const csvText = fs.readFileSync('150.txt', 'utf8');
//  boss, attack, gem, round, increase
// minion, attack, gem, avg, increase %

// 用 papaparse 解析为对象数组
const { data: rows } = parse(csvText, {
    header: true,
    skipEmptyLines: true,
    dynamicTyping: true,
    transformHeader: header => header.toLowerCase().replace(/\s+/g, '')
});

// 数据预处理：将数字转为数值类型，并生成分组名
const points = rows.map(row => ({
    x: parseFloat(row.attack),
    y: parseFloat(row.increase),
    group: `${row.minion}`
}));


// 分组：根据 group 值划分不同线条
const grouped = {};
for (const pt of points) {
    if (!grouped[pt.group]) grouped[pt.group] = [];
    grouped[pt.group].push({ x: pt.x, y: pt.y });
}

// 获取所有 x 和 y 的最大最小值，用于缩放
const allX = points.map(p => p.x);
const allY = points.map(p => p.y);
const xMin = Math.min(...allX);
const xMax = Math.max(...allX);
const yMin = Math.min(...allY);
const yMax = Math.max(...allY);

// 缩放函数：将数据坐标转换为图像像素坐标
const scaleX = x => padding + ((x - xMin) / (xMax - xMin)) * (width - 2 * padding);
const scaleY = y => height - padding - ((y - yMin) / (yMax - yMin)) * (height - 2 * padding);

// 背景填充为白色
ctx.fillStyle = '#fff';
ctx.fillRect(0, 0, width, height);

// 坐标轴
ctx.strokeStyle = '#000';
ctx.lineWidth = 2;
ctx.beginPath();
ctx.moveTo(padding, padding);                 // 上边界
ctx.lineTo(padding, height - padding);        // Y 轴
ctx.lineTo(width - padding, height - padding); // X 轴
ctx.stroke();

// 网格线和刻度
ctx.strokeStyle = '#ccc';
ctx.fillStyle = '#000';
ctx.font = '12px sans-serif';
const ticks = 10;
for (let i = 0; i <= ticks; i++) {
    const tx = xMin + (i / ticks) * (xMax - xMin);
    const ty = yMin + (i / ticks) * (yMax - yMin);
    const px = scaleX(tx);
    const py = scaleY(ty);

    // 垂直线
    ctx.beginPath();
    ctx.moveTo(px, padding);
    ctx.lineTo(px, height - padding);
    ctx.stroke();
    ctx.fillText(tx.toFixed(1), px - 10, height - padding + 15);

    // 水平线
    ctx.beginPath();
    ctx.moveTo(padding, py);
    ctx.lineTo(width - padding, py);
    ctx.stroke();
    ctx.fillText(ty.toFixed(1), padding - 40, py + 4);
}

// 自动配色：根据组数动态生成颜色（使用 HSL）
const groupKeys = Object.keys(grouped);
const getColor = i => `hsl(${(i * 360) / groupKeys.length}, 70%, 50%)`;

// 画每一组折线
groupKeys.forEach((group, index) => {
    const pts = grouped[group].sort((a, b) => a.x - b.x);
    const color = getColor(index);

    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    pts.forEach((pt, i) => {
        const px = scaleX(pt.x);
        const py = scaleY(pt.y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // 图例文字
    const lastPt = pts[pts.length - 1];
    const labelX = scaleX(lastPt.x) + 8;
    const labelY = scaleY(lastPt.y);

    ctx.fillStyle = color;
    ctx.font = '12px sans-serif';
    ctx.fillText(group, labelX, labelY + 4); // +4 是为了稍微对齐中心
});

// 标题和轴标签
ctx.fillStyle = 'black';
ctx.font = '16px sans-serif';
ctx.fillText('150级受罚者之灾对不同数量小怪的增伤曲线', width / 2 - 160, 35);
ctx.fillText('攻击次数', width - 120, height - 20);

// Y 轴标签（旋转绘制）
ctx.save();
ctx.translate(20, 35);
ctx.fillText('增伤%', 0, 0);
ctx.restore();

// 导出 PNG 文件
fs.existsSync('output.png') && fs.unlinkSync('output.png');
const out = fs.createWriteStream('output.png');
canvas.createPNGStream().pipe(out);
out.on('finish', () => {
    console.log('✅ 图像已生成：output.png');
});
