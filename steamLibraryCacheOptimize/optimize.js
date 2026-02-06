const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const sharp = require('sharp');

// 配置参数
const MIN_SIZE = 4096; // 8KB，更小的文件在压缩后占用的磁盘空间不会再变小，没有意义了。
const TARGET_RATIO = 0.5; // 目标压缩率，并非一定能达到。
const MAX_TARGET_SIZE = 50 * 1024; // 目标大小的最大值，和上一条一起取两者较小值。
const LOG_FILE = path.join(__dirname, 'log.txt');
const CONCURRENCY = 8 // 根据CPU核心数设置
const MAX_QUALITY_STEPS = 8; // 最多8次质量调整，二分法8次可以完全覆盖 0-100 的值。

// 要处理的目录
const targetDirs = [
    // '.\\test',
    'C:\\Program Files (x86)\\Steam\\appcache\\librarycache',
    'C:\\Sands\\Starve01\\appcache\\librarycache',
    'C:\\Sands\\Starve02\\appcache\\librarycache',
    'C:\\Sands\\Starve03\\appcache\\librarycache',
    'C:\\Sands\\Starve04\\appcache\\librarycache',
    'C:\\Sands\\Starve05\\appcache\\librarycache',
    'C:\\Sands\\Starve06\\appcache\\librarycache',
    'C:\\Sands\\Starve07\\appcache\\librarycache',
    'C:\\Sands\\Starve08\\appcache\\librarycache',
].map(dir => path.resolve(dir)); // 转换为绝对路径

if (!isMainThread) {
    const { filePath, originalSize, targetSize } = workerData;

    (async () => {
        try {
            const inputBuffer = await fs.promises.readFile(filePath);
            let bestBuffer = inputBuffer;
            let bestSize = inputBuffer.length;
            const ext = path.extname(filePath).toLowerCase();

            if (bestSize <= targetSize) {
                parentPort.postMessage({
                    filePath,
                    originalSize,
                    newSize: bestSize,
                    buffer: bestBuffer
                });
                return;
            }

            if (ext === '.jpg' || ext === '.jpeg') {
                let low = 1, high = 100;

                for (let i = 0; i < MAX_QUALITY_STEPS && low <= high; i++) {
                    const quality = Math.floor((low + high) / 2);
                    const outputBuffer = await sharp(inputBuffer)
                        .jpeg({
                            quality,
                            mozjpeg: true,
                        })
                        .toBuffer();

                    const outputSize = outputBuffer.length;

                    if (outputSize <= targetSize) {
                        bestBuffer = outputBuffer;
                        bestSize = outputSize;
                        bestQuality = quality;
                        low = quality + 1;
                    } else {
                        high = quality - 1;
                    }
                }
            } else if (ext === '.png') {
                const compressionOptions = [
                    { compressionLevel: 9, adaptiveFiltering: true },
                    { compressionLevel: 9, adaptiveFiltering: true, palette: true }
                ];

                for (const options of compressionOptions) {
                    const outputBuffer = await sharp(inputBuffer)
                        .png(options)
                        .toBuffer();

                    const outputSize = outputBuffer.length;

                    if (outputSize <= targetSize || outputSize < bestSize) {
                        bestBuffer = outputBuffer;
                        bestSize = outputSize;
                    }

                    if (bestSize <= targetSize) break;
                }
            } else {
                throw new Error(`不支持的格式: ${ext}`);
            }

            parentPort.postMessage({
                filePath,
                originalSize,
                newSize: bestSize,
                buffer: bestBuffer
            });
        } catch (err) {
            parentPort.postMessage({
                error: `处理失败 [${filePath}]: ${err.message}`,
                filePath
            });
        }
    })();
}

// 主线程处理
async function main() {
    // 检查目录是否存在
    const validDirs = [];
    for (const dir of targetDirs) {
        try {
            const stats = await fs.promises.stat(dir);
            if (stats.isDirectory()) {
                validDirs.push(dir);
            } else {
                console.warn(`目录路径错误: ${dir}`);
            }
        } catch (err) {
            console.warn(`无法访问目录 ${dir}: ${err.message}`);
        }
    }

    if (validDirs.length === 0) {
        console.error('没有定义处理目标目录');
        process.exit(1);
    }

    console.log(`Working on:\n${validDirs.join('\n')}`);

    // 创建日志
    fs.writeFileSync(LOG_FILE, 'filePath, oldSize, newSize\n');

    // 收集所有图片文件
    const imageFiles = [];

    async function collectImages(dirPath) {
        const items = await fs.promises.readdir(dirPath, { withFileTypes: true });

        for (const item of items) {
            const fullPath = path.join(dirPath, item.name);

            if (item.isDirectory()) {
                await collectImages(fullPath);
            } else if (
                item.isFile() &&
                ['.jpg', '.jpeg', '.png'].includes(path.extname(fullPath).toLowerCase())
            ) {
                try {
                    const stats = await fs.promises.stat(fullPath);
                    if (stats.size >= MIN_SIZE) {
                        imageFiles.push({
                            path: fullPath,
                            size: stats.size
                        });
                    }
                } catch (err) {
                    console.warn(`Reading Error ${fullPath}: ${err.message}`);
                }
            }
        }
    }

    console.log('构建优化文件列表...');
    for (const dir of validDirs) {
        console.log(`- 扫描目录: ${dir}`);
        await collectImages(dir);
    }

    console.log(`找到 ${imageFiles.length} 个待处理图片`);

    if (imageFiles.length === 0) {
        console.log('没有符合条件的图片需要处理');
        process.exit(0);
    }

    // 处理队列
    const processingQueue = [...imageFiles];
    let processedCount = 0;
    let activeWorkers = 0;
    const startTime = Date.now();

    // 日志写入队列
    const logQueue = [];
    let isLogging = false;

    async function flushLogQueue() {
        if (isLogging || logQueue.length === 0) return;

        isLogging = true;
        const logs = [...logQueue];
        logQueue.length = 0;

        await fs.promises.appendFile(LOG_FILE, logs.join(''));
        isLogging = false;

        if (logQueue.length > 0) {
            setImmediate(flushLogQueue);
        }
    }

    function addLogEntry(entry) {
        logQueue.push(entry);
        if (logQueue.length > 10) {
            flushLogQueue();
        }
    }

    // 处理单个文件
    function processNextFile() {
        if (processingQueue.length === 0 && activeWorkers === 0) {
            // 所有任务完成
            flushLogQueue().then(() => {
                const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
                console.log(`\n所有图片处理完成! 共处理 ${imageFiles.length} 个文件, 耗时 ${elapsed} 秒`);
            });
            return;
        }

        if (processingQueue.length === 0 || activeWorkers >= CONCURRENCY) {
            return;
        }

        activeWorkers++;
        const file = processingQueue.shift();
        const targetSize = Math.min(
            Math.floor(file.size * TARGET_RATIO),
            MAX_TARGET_SIZE
        );

        const worker = new Worker(__filename, {
            workerData: {
                filePath: file.path,
                originalSize: file.size,
                targetSize
            }
        });

        worker.on('message', async (result) => {
            activeWorkers--;

            if (result.error) {
                console.error(result.error);
                processNextFile();
                return;
            }

            processedCount++;

            // 更新进度
            const progress = Math.floor((processedCount / imageFiles.length) * 100);
            process.stdout.write(`\r处理中: ${progress}% (${processedCount}/${imageFiles.length})`);

            // 仅当有实际压缩时才写入
            if (result.newSize < result.originalSize) {
                await fs.promises.writeFile(result.filePath, result.buffer);
            }

            // 记录日志
            addLogEntry(`"${result.filePath}",${result.originalSize},${result.newSize}\n`);

            processNextFile();
        });

        worker.on('error', (err) => {
            activeWorkers--;
            console.error(`工作线程错误 [${file.path}]:`, err.message);
            processNextFile();
        });

        processNextFile();
    }

    // 启动处理
    console.log(`使用 ${CONCURRENCY} 个工作线程...`);
    processNextFile();
}

// 启动程序
if (isMainThread) {
    main().catch(err => {
        console.error('处理中断:', err);
        process.exit(1);
    });
}