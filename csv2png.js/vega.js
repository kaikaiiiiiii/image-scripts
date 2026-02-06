const fs = require('fs');

// 1. 定义 Vega-Lite 图表规范
const vegaliteSpec = {
    width: 400,
    height: 400,
    description: 'y = x Line Chart',
    data: {
        name: 'table',
        // 生成从 0 到 10 的数据点，间隔 0.5
        values: [
            { "x": 0, "y": 28, "series": "0" }, { "x": 0, "y": 20, "series": "1" },
            { "x": 1, "y": 43, "series": "0" }, { "x": 1, "y": 35, "series": "1" },
            { "x": 2, "y": 81, "series": "0" }, { "x": 2, "y": 10, "series": "1" },
            { "x": 3, "y": 19, "series": "0" }, { "x": 3, "y": 15, "series": "1" },
            { "x": 4, "y": 52, "series": "0" }, { "x": 4, "y": 48, "series": "1" },
            { "x": 5, "y": 24, "series": "0" }, { "x": 5, "y": 28, "series": "1" },
            { "x": 6, "y": 87, "series": "0" }, { "x": 6, "y": 66, "series": "1" },
            { "x": 7, "y": 17, "series": "0" }, { "x": 7, "y": 27, "series": "1" },
            { "x": 8, "y": 68, "series": "0" }, { "x": 8, "y": 16, "series": "1" },
            { "x": 9, "y": 49, "series": "0" }, { "x": 9, "y": 25, "series": "1" }
        ]
    },
    mark: {
        type: 'line',
        strokeWidth: 2,
        stroke: 'steelblue',
        interpolate: 'cardinal',
        tension: 0.5
    },
    encoding: {
        x: {
            field: 'x',
            type: 'quantitative',
            scale: { domain: [0, 10] },
            axis: { title: 'X Axis' }
        },
        y: {
            field: 'y',
            type: 'quantitative',
            scale: { domain: [0, 100] },
            axis: { title: 'Y Axis' }
        }
    }
};



// 3. 创建 Vega 视图并生成 SVG
async function generateSVG(vegaliteSpec) {

    const vega = await import('vega');
    const vl = await import('vega-lite');

    // 2. 将 Vega-Lite 规范编译为 Vega 规范
    const vegaSpec = vl.compile(vegaliteSpec).spec;

    try {
        // 解析 Vega 规范
        const runtimeSpec = vega.parse(vegaSpec);

        // 创建视图
        const view = new vega.View(runtimeSpec, {
            renderer: 'none' // 不需要实际渲染器
        });

        // 生成 SVG 字符串
        const svg = await view.toSVG();

        fs.unlinkSync('chart.svg');
        fs.writeFileSync('chart.svg', svg);
        console.log('SVG generated successfully:\n');

    } catch (err) {
        console.error('Error generating SVG:', err);
    }
}

// 执行生成
generateSVG(vegaliteSpec);