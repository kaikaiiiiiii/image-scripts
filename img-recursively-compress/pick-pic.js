const fs = require('fs/promises');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

// 配置文件
const config = {
    minWidth: 1920,      // 最小宽度阈值
    minHeight: 1080,     // 最小高度阈值
    minRatio: 1.5,      // 最小宽高比阈值
    maxRatio: 2,      // 最大宽高比阈值
    workerCount: 4      // 工作线程数量
};

// 支持的图片格式和对应的魔数（文件头部特征）
const IMAGE_SIGNATURES = {
    // JPEG: FF D8 FF
    'jpg': Buffer.from([0xFF, 0xD8, 0xFF]),
    'jpeg': Buffer.from([0xFF, 0xD8, 0xFF]),
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    'png': Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    // GIF: 47 49 46 38
    'gif': Buffer.from('GIF8', 'ascii'),
    // WEBP: 52 49 46 46 xx xx xx xx 57 45 42 50
    'webp': Buffer.from('RIFF', 'ascii'),
    // BMP: 42 4D
    'bmp': Buffer.from('BM', 'ascii'),
    // TIFF: 49 49 2A 00 (little endian) or 4D 4D 00 2A (big endian)
    'tiff': Buffer.from([0x49, 0x49, 0x2A, 0x00]),
    'tif': Buffer.from([0x49, 0x49, 0x2A, 0x00]),
    // HEIF/HEIC: ftypheic, ftype, ftpymif1, etc
    'heic': Buffer.from('ftyp', 'ascii'),
    'heif': Buffer.from('ftyp', 'ascii'),
    // AVIF: ftypavif
    'avif': Buffer.from('ftypavif', 'ascii')
};

/**
 * 通过文件头部字节检测图片类型
 */
async function detectImageType(filePath) {
    try {
        const fileHandle = await fs.open(filePath, 'r');
        const buffer = Buffer.alloc(12); // 读取前12个字节

        const { bytesRead } = await fileHandle.read(buffer, 0, 12, 0);
        await fileHandle.close();

        if (bytesRead < 12) return null;

        // 检查各种图片格式
        for (const [ext, signature] of Object.entries(IMAGE_SIGNATURES)) {
            if (buffer.slice(0, signature.length).equals(signature)) {
                // 特殊处理WEBP，需要检查是否有"WEBP"字样
                if (ext === 'webp') {
                    if (buffer.toString('ascii', 8, 12) === 'WEBP') {
                        return ext;
                    }
                }
                // 特殊处理HEIF/HEIC/AVIF，检查ftyp后的品牌
                else if (ext === 'heic' || ext === 'heif' || ext === 'avif') {
                    const ftyp = buffer.slice(4, 8).toString('ascii');
                    if (ext === 'avif' && ftyp === 'avif') return 'avif';
                    if ((ext === 'heic' || ext === 'heif') &&
                        (ftyp === 'heic' || ftyp === 'heix' || ftyp === 'hevc' ||
                            ftyp === 'heim' || ftyp === 'heis' || ftyp === 'hevm' ||
                            ftyp === 'hevs' || ftyp === 'mif1')) {
                        return ext;
                    }
                }
                // 其他格式直接返回
                else {
                    return ext;
                }
            }
        }

        return null;
    } catch (error) {
        return null;
    }
}

/**
 * 工作线程的处理函数
 */
async function workerProcess() {
    const { source, destination, files, config } = workerData;

    const sharp = require('sharp');
    const path = require('path');
    const fs = require('fs/promises');

    const results = {
        processed: 0,
        moved: 0,
        errors: 0
    };

    for (const file of files) {
        const filePath = path.join(source, file);

        try {
            results.processed++;

            // 检测是否为图片文件
            const imageType = await detectImageType(filePath);
            if (!imageType) {
                continue; // 不是图片，跳过
            }

            // 使用sharp读取图片信息
            const metadata = await sharp(filePath).metadata();

            // 检查是否成功读取到宽高
            if (!metadata.width || !metadata.height ||
                metadata.width <= 0 || metadata.height <= 0) {
                continue;
            }

            const width = metadata.width;
            const height = metadata.height;
            const ratio = width / height;

            // 应用过滤条件
            if (width >= config.minWidth &&
                height >= config.minHeight &&
                ratio >= config.minRatio &&
                ratio <= config.maxRatio) {

                // 构建目标路径
                const relativePath = path.relative(source, filePath);
                const destPath = path.join(destination, relativePath);
                const destDir = path.dirname(destPath);

                try {
                    // 创建目标目录（如果不存在）
                    await fs.mkdir(destDir, { recursive: true });

                    // 移动文件
                    await fs.rename(filePath, destPath);
                    results.moved++;

                    // 立即报告移动成功
                    parentPort.postMessage({
                        type: 'moved',
                        data: {
                            source: filePath,
                            destination: destPath,
                            width,
                            height,
                            ratio: ratio.toFixed(2)
                        }
                    });
                } catch (moveError) {
                    results.errors++;
                    parentPort.postMessage({
                        type: 'error',
                        data: {
                            file: filePath,
                            error: moveError.message
                        }
                    });
                }
            }
        } catch (error) {
            // sharp无法读取的文件，或访问权限等问题，跳过
            results.errors++;
            parentPort.postMessage({
                type: 'error',
                data: {
                    file: filePath,
                    error: error.message
                }
            });
        }
    }

    return results;
}

/**
 * 主线程：管理工作线程并处理结果
 */
async function mainThread(source, destination) {
    console.log('开始处理图片...');
    console.log(`源目录: ${source}`);
    console.log(`目标目录: ${destination}`);
    console.log(`配置: 最小宽度=${config.minWidth}, 最小高度=${config.minHeight}, 宽高比范围=${config.minRatio}-${config.maxRatio}`);
    console.log(`使用 ${config.workerCount} 个工作线程\n`);

    try {
        // 收集所有文件
        const allFiles = [];

        async function collectFiles(dir) {
            const entries = await fs.readdir(dir, { withFileTypes: true });

            for (const entry of entries) {
                const fullPath = path.join(dir, entry.name);

                if (entry.isDirectory()) {
                    await collectFiles(fullPath);
                } else if (entry.isFile()) {
                    const relativePath = path.relative(source, fullPath);
                    allFiles.push(relativePath);
                }
            }
        }

        await collectFiles(source);
        console.log(`找到 ${allFiles.length} 个文件需要处理\n`);

        // 将文件分割给各个工作线程
        const filesPerWorker = Math.ceil(allFiles.length / config.workerCount);
        const workers = [];
        let totalMoved = 0;
        let totalErrors = 0;
        let totalProcessed = 0;

        // 设置消息监听器
        function setupWorkerListeners(worker, workerId) {
            worker.on('message', (message) => {
                if (message.type === 'moved') {
                    console.log(`[Worker ${workerId}] 已移动: ${path.basename(message.data.source)} -> ${path.relative(destination, message.data.destination)}`);
                    console.log(`  尺寸: ${message.data.width}x${message.data.height}, 宽高比: ${message.data.ratio}`);
                    totalMoved++;
                } else if (message.type === 'error') {
                    console.error(`[Worker ${workerId}] 错误处理文件 ${message.data.file}: ${message.data.error}`);
                    totalErrors++;
                }
            });

            worker.on('error', (error) => {
                console.error(`[Worker ${workerId}] 工作线程错误:`, error);
            });
        }

        // 创建并启动工作线程
        for (let i = 0; i < Math.min(config.workerCount, allFiles.length); i++) {
            const start = i * filesPerWorker;
            const end = start + filesPerWorker;
            const workerFiles = allFiles.slice(start, end);

            const worker = new Worker(__filename, {
                workerData: {
                    source,
                    destination,
                    files: workerFiles,
                    config
                }
            });

            setupWorkerListeners(worker, i + 1);

            workers.push(new Promise((resolve, reject) => {
                worker.on('message', (message) => {
                    // 处理最终统计结果
                    if (message.type === 'stats') {
                        totalProcessed += message.data.processed;
                        resolve(message.data);
                    }
                });
                worker.on('error', reject);
                worker.on('exit', (code) => {
                    if (code !== 0) {
                        reject(new Error(`Worker stopped with exit code ${code}`));
                    }
                });
            }));
        }

        // 等待所有工作线程完成并发送统计信息
        const results = await Promise.all(workers.map((promise, index) => {
            return promise.catch(error => {
                console.error(`Worker ${index + 1} 失败:`, error.message);
                return { processed: 0, moved: 0, errors: 1 };
            });
        }));

        // 汇总统计信息
        const finalStats = results.reduce((acc, stats) => {
            acc.processed += stats.processed || 0;
            acc.moved += stats.moved || 0;
            acc.errors += stats.errors || 0;
            return acc;
        }, { processed: 0, moved: 0, errors: 0 });

        console.log('\n' + '='.repeat(50));
        console.log('处理完成！');
        console.log(`总计处理: ${finalStats.processed} 个文件`);
        console.log(`成功移动: ${totalMoved} 个文件`);
        console.log(`错误数量: ${totalErrors} 个`);
        console.log('='.repeat(50));

    } catch (error) {
        console.error('处理过程中发生错误:', error);
    }
}

/**
 * 工作线程入口点
 */
if (!isMainThread) {
    workerProcess()
        .then(result => {
            // 先发送最终统计信息
            parentPort.postMessage({
                type: 'stats',
                data: result
            });
        })
        .catch(error => {
            console.error('Worker error:', error);
            parentPort.postMessage({
                type: 'stats',
                data: { processed: 0, moved: 0, errors: 1 }
            });
        });
}

/**
 * 脚本入口点
 */
async function main() {
    const args = process.argv.slice(2);

    if (args.length < 2) {
        console.log('用法: node script.js <Source> <Destination>');
        console.log('示例: node script.js ./input ./output');
        process.exit(1);
    }

    const source = path.resolve(args[0]);
    const destination = path.resolve(args[1]);

    try {
        // 检查源目录是否存在
        await fs.access(source);
    } catch (error) {
        console.error(`源目录不存在或无访问权限: ${source}`);
        process.exit(1);
    }

    // 确保目标目录存在
    await fs.mkdir(destination, { recursive: true });

    // 运行主线程逻辑
    await mainThread(source, destination);
}

// 启动脚本
if (isMainThread) {
    main().catch(console.error);
}