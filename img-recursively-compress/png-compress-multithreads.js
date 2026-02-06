/**
 * PNG 无损压缩脚本（多 worker，结果优先版）
 *
 * 设计目标：
 * 1. 递归扫描目录下所有 PNG
 * 2. 多 worker 并行处理
 * 3. 对每个 PNG 尝试多种无损压缩策略
 * 4. 所有结果在内存中比较，选择体积最小者
 * 5. 仅在确实变小的情况下替换原文件
 *
 * 特点：
 * - pull-based worker 模型（无队列 / 无 EventEmitter）
 * - worker_threads 不受 libuv 4 线程限制
 * - 避免中间文件污染目录
 * - 逻辑简单、状态少、可推理
 */

const fs = require('fs').promises;
const path = require('path');
const os = require('os');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

/* ============================
 * 基础工具函数
 * ============================ */

/**
 * PNG 文件签名校验（防止误处理）
 */
async function isValidPng(filePath) {
    try {
        const fh = await fs.open(filePath, 'r');
        const buf = Buffer.alloc(8);
        await fh.read(buf, 0, 8, 0);
        await fh.close();
        return buf.equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));
    } catch {
        return false;
    }
}

function formatSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/**
 * 递归收集 PNG 文件
 */
async function collectPngFiles(dir) {
    const result = [];

    async function walk(current) {
        const entries = await fs.readdir(current, { withFileTypes: true });
        for (const e of entries) {
            const full = path.join(current, e.name);
            if (e.isDirectory()) {
                await walk(full);
            } else if (e.isFile() && path.extname(e.name).toLowerCase() === '.png') {
                result.push(full);
            }
        }
    }

    await walk(dir);
    return result;
}

/* ============================
 * Worker 逻辑
 * ============================ */

/**
 * 尝试多种无损 PNG 压缩策略，并返回最小 buffer
 *
 * 重要说明：
 * - sharp / libvips 并不能枚举“所有可能的 PNG 状态”
 * - 这里只尝试“已知互补、且实践中常见有效”的策略
 * - 每种策略完整跑一遍，然后选 size 最小者
 */
async function compressPngBest(filePath) {
    const sharp = require('sharp');

    const originalBuffer = await fs.readFile(filePath);
    const originalSize = originalBuffer.length;

    let bestBuffer = originalBuffer;
    let bestSize = originalSize;

    /**
     * 策略列表
     *
     * 说明：
     * - palette: true/false 是最关键的分支
     * - compressionLevel / effort 拉满（结果优先）
     * - adaptiveFiltering 打开
     *
     * 如果你将来想加策略，只需要往这里 append
     */
    const strategies = [
        {
            name: 'palette-on',
            options: {
                compressionLevel: 9,
                effort: 10,
                adaptiveFiltering: true,
                palette: true,
                quality: 100,
                dither: 0
            }
        },
        {
            name: 'palette-off',
            options: {
                compressionLevel: 9,
                effort: 10,
                adaptiveFiltering: true,
                palette: false,
                quality: 100
            }
        }
    ];

    for (const s of strategies) {
        try {
            const buf = await sharp(originalBuffer)
                .png(s.options)
                .toBuffer();

            if (buf.length < bestSize) {
                bestBuffer = buf;
                bestSize = buf.length;
            }
        } catch {
            // 某些策略对特定 PNG 失败是正常情况，直接跳过
        }
    }

    return {
        originalSize,
        bestSize,
        bestBuffer,
        improved: bestSize < originalSize
    };
}

/**
 * worker 主函数（pull-based）
 */
async function workerMain() {
    const { workerId } = workerData;

    parentPort.on('message', async (msg) => {
        if (msg.type === 'task') {
            const filePath = msg.filePath;

            try {
                if (!(await isValidPng(filePath))) {
                    parentPort.postMessage({
                        type: 'done',
                        originalPath: filePath,
                        skipped: true,
                        reason: 'invalid png file'
                    });
                    return;
                }

                const result = await compressPngBest(filePath);

                if (!result.improved) {
                    parentPort.postMessage({
                        type: 'done',
                        originalPath: filePath,
                        skipped: true,
                        originalSize: result.originalSize,
                        reason: 'no improvement'
                    });
                    return;
                }

                /**
                 * 写文件策略说明：
                 * - 不直接 writeFile 覆盖
                 * - 先写入 tmp 文件
                 * - 再 rename 覆盖原文件（原子）
                 */

                const tmpPath = path.join(
                    path.parse(filePath).dir,
                    `png-compress-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.png`
                );

                await fs.writeFile(tmpPath, result.bestBuffer);
                await fs.rename(tmpPath, filePath);

                parentPort.postMessage({
                    type: 'done',
                    originalPath: filePath,
                    saved: result.originalSize - result.bestSize,
                    originalSize: result.originalSize
                });
            } catch (err) {
                parentPort.postMessage({
                    type: 'error',
                    error: err.message
                });
            }
        }
    });

    // 告诉主线程我准备好了，可以拉任务
    parentPort.postMessage({ type: 'ready', workerId });
}

/* ============================
 * 主线程逻辑
 * ============================ */

async function main() {
    const targetDir = process.argv[2];
    const workerCount = Math.min(
        parseInt(process.argv[3]) || Math.max(2, Math.min(os.cpus().length - 1, 8)),
        16
    );

    if (!targetDir) {
        console.log('用法: node compress-png.js <目录> [worker数量]');
        process.exit(1);
    }

    const files = await collectPngFiles(path.resolve(targetDir));
    if (files.length === 0) {
        console.log('未找到 PNG 文件');
        return;
    }

    console.log(`找到 ${files.length} 个 PNG`);
    console.log(`启动 ${workerCount} 个 worker\n`);

    let index = 0;
    let finished = 0;
    let savedBytes = 0;

    function nextTask() {
        if (index >= files.length) return null;
        return files[index++];
    }

    const workers = [];

    for (let i = 0; i < workerCount; i++) {
        const worker = new Worker(__filename, {
            workerData: { workerId: i }
        });

        worker.on('message', (msg) => {
            if (msg.type === 'ready') {
                const task = nextTask();
                if (task) {
                    worker.postMessage({ type: 'task', filePath: task });
                }
            }

            if (msg.type === 'done') {
                finished++;
                if (msg.saved) savedBytes += msg.saved;

                if (msg.skipped) {
                    console.log(`${msg.originalPath} 跳过：(${msg.reason})`);
                } else {
                    console.log(`${msg.originalPath} 节约 ${formatSize(msg.saved)}) | ${((msg.saved / msg.originalSize) * 100).toFixed(2)}%`);
                }

                const task = nextTask();
                if (task) {
                    worker.postMessage({ type: 'task', filePath: task });
                } else {
                    worker.terminate();
                }

                if (finished === files.length) {
                    console.log('\n================================');
                    console.log('处理完成');
                    console.log(`节省空间: ${formatSize(savedBytes)}`);
                    console.log('================================');
                }
            }

            if (msg.type === 'error') {
                finished++;
                console.error('错误:', msg.error);
            }
        });

        workers.push(worker);
    }
}

/* ============================
 * 入口判断
 * ============================ */

if (isMainThread) {
    try {
        require.resolve('sharp');
    } catch {
        console.error('请先安装 sharp: npm install sharp');
        process.exit(1);
    }

    main().catch(err => {
        console.error(err);
        process.exit(1);
    });
} else {
    workerMain();
}
