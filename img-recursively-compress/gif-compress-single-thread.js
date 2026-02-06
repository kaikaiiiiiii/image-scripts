const fs = require('fs').promises;
const path = require('path');
const { spawn, execSync } = require('child_process');
const crypto = require('crypto');

/**
 * 检查文件是否是有效的 GIF 图片
 */
async function isValidGif(filePath) {
    try {
        const stats = await fs.stat(filePath);
        if (!stats.isFile() || stats.size === 0 || stats.size < 6) {
            return false;
        }

        const buffer = Buffer.alloc(6);
        const fileHandle = await fs.open(filePath, 'r');
        try {
            const { bytesRead } = await fileHandle.read(buffer, 0, 6, 0);
            if (bytesRead !== 6) return false;
        } finally {
            await fileHandle.close();
        }

        const header1 = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]);
        const header2 = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);

        return buffer.equals(header1) || buffer.equals(header2);
    } catch (error) {
        return false;
    }
}

/**
 * 使用 gifsicle 获取详细分析信息
 */
async function analyzeGifWithGifsicle(filePath) {
    return new Promise((resolve) => {
        try {
            const gifsicle = spawn('gifsicle', [
                '--info',
                '--verbose',
                filePath
            ]);

            let stdout = '';
            let stderr = '';

            gifsicle.stdout.on('data', (data) => {
                stdout += data.toString();
            });

            gifsicle.stderr.on('data', (data) => {
                stderr += data.toString();
            });

            gifsicle.on('close', (code) => {
                if (code === 0) {
                    resolve({ success: true, output: stdout });
                } else {
                    resolve({ success: false, error: stderr });
                }
            });

            setTimeout(() => {
                gifsicle.kill();
                resolve({ success: false, error: '超时' });
            }, 10000);
        } catch (error) {
            resolve({ success: false, error: error.message });
        }
    });
}

/**
 * 寻找最佳无损压缩方案
 */
async function findOptimalCompression(filePath, originalSize) {
    const strategies = [];
    let bestResult = { size: originalSize, args: null, buffer: null };

    // 策略1: 基础优化
    strategies.push(['-O3', '--careful', '--no-warnings']);

    // 策略2: 尝试不同的优化级别
    strategies.push(['-O3', '--optimize=keep-empty', '--no-warnings']);
    strategies.push(['-O3', '--optimize', '--no-warnings']);

    // 策略3: 尝试移除不必要的元数据
    strategies.push(['-O3', '--no-comments', '--no-extensions', '--no-warnings']);

    // 策略4: 尝试不同的颜色表策略
    strategies.push(['-O3', '--color-method', 'diversity', '--no-warnings']);
    strategies.push(['-O3', '--color-method', 'blend-diversity', '--no-warnings']);

    // 策略5: 尝试保留交错模式（如果原图有）
    const analysis = await analyzeGifWithGifsicle(filePath);
    if (analysis.success && analysis.output.includes('interlaced')) {
        strategies.push(['-O3', '--interlace', '--no-warnings']);
    } else {
        strategies.push(['-O3', '--no-interlace', '--no-warnings']);
    }

    // 策略6: 尝试不同的字典大小
    strategies.push(['-O3', '--careful', '--no-warnings', '--dictionary-size', '12']);
    strategies.push(['-O3', '--careful', '--no-warnings', '--dictionary-size', '13']);

    // 执行所有策略
    for (const args of strategies) {
        try {
            const result = await compressWithArgs(filePath, args);
            if (result && result.size < bestResult.size && result.size > 0) {
                bestResult = result;
                console.log(`  [发现更优] ${args.join(' ')} => ${result.size} bytes`);
            }
        } catch (error) {
            // 忽略失败的策略
        }
    }

    return bestResult;
}

/**
 * 使用指定参数压缩
 */
async function compressWithArgs(filePath, args) {
    return new Promise((resolve) => {
        try {
            const tempOutput = path.join(require('os').tmpdir(),
                `gif_test_${crypto.randomBytes(8).toString('hex')}.gif`);

            const finalArgs = [...args, '-o', tempOutput, filePath];
            const gifsicle = spawn('gifsicle', finalArgs);

            gifsicle.on('close', async (code) => {
                if (code === 0) {
                    try {
                        const stats = await fs.stat(tempOutput);
                        const buffer = await fs.readFile(tempOutput);
                        await fs.unlink(tempOutput);

                        // 验证压缩后的文件
                        if (await isValidGifBuffer(buffer)) {
                            resolve({ size: stats.size, args: args, buffer: buffer });
                        } else {
                            resolve(null);
                        }
                    } catch (error) {
                        resolve(null);
                    }
                } else {
                    resolve(null);
                }
            });

            setTimeout(async () => {
                gifsicle.kill();
                try {
                    await fs.unlink(tempOutput);
                } catch (e) { }
                resolve(null);
            }, 15000);
        } catch (error) {
            resolve(null);
        }
    });
}

/**
 * 使用多遍压缩（有时候重新压缩已压缩的GIF能得到更好的结果）
 */
async function multipassCompression(filePath, originalSize) {
    console.log(`  [多遍压缩] 开始尝试多遍优化...`);

    let currentPath = filePath;
    let currentSize = originalSize;
    let iteration = 0;
    let improved = false;

    // 最多尝试3遍，防止无限循环
    while (iteration < 3) {
        iteration++;

        const result = await findOptimalCompression(currentPath, currentSize);

        if (result.size < currentSize && result.buffer) {
            // 如果发现更好的压缩，继续尝试
            const tempPath = path.join(require('os').tmpdir(),
                `gif_iter_${crypto.randomBytes(8).toString('hex')}.gif`);

            await fs.writeFile(tempPath, result.buffer);
            currentPath = tempPath;
            currentSize = result.size;
            improved = true;

            console.log(`  [第${iteration}遍] 大小: ${currentSize} bytes`);
        } else {
            // 没有进一步优化，停止
            break;
        }
    }

    if (improved) {
        // 读取最终结果
        const finalBuffer = await fs.readFile(currentPath);

        // 清理临时文件
        if (currentPath !== filePath) {
            await fs.unlink(currentPath).catch(() => { });
        }

        return finalBuffer;
    }

    return null;
}

/**
 * 验证缓冲区是否为有效 GIF
 */
async function isValidGifBuffer(buffer) {
    if (!buffer || buffer.length < 6) return false;

    const header = buffer.slice(0, 6);
    const header1 = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]);
    const header2 = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);

    return header.equals(header1) || header.equals(header2);
}

/**
 * 格式化文件大小
 */
function formatFileSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * 检查 gifsicle 是否支持特定参数
 */
async function checkGifsicleCapabilities() {
    try {
        const result = execSync('gifsicle --help 2>&1', { encoding: 'utf8' });
        const capabilities = {
            hasColorMethod: result.includes('--color-method'),
            hasDictionarySize: result.includes('--dictionary-size'),
            hasOptimizeOption: result.includes('--optimize'),
            version: ''
        };

        // 提取版本
        const versionMatch = result.match(/gifsicle\s+(\d+\.\d+\.\d+)/i);
        if (versionMatch) {
            capabilities.version = versionMatch[1];
        }

        return capabilities;
    } catch (error) {
        return null;
    }
}

/**
 * 压缩单个 GIF 文件
 */
async function compressGif(filePath) {
    const result = { success: false, savedBytes: 0, ratio: 0 };

    try {
        console.log(`\n${'='.repeat(50)}`);
        console.log(`[处理文件] ${path.basename(filePath)}`);

        // 1. 验证是否为有效 GIF
        if (!(await isValidGif(filePath))) {
            console.log(`[跳过] 无效的 GIF 文件`);
            return result;
        }

        // 2. 获取原始文件大小
        const originalStats = await fs.stat(filePath);
        const originalSize = originalStats.size;
        console.log(`[原始大小] ${formatFileSize(originalSize)} (${originalSize} bytes)`);

        if (originalSize < 1024) {
            console.log(`[跳过] 文件过小，无需压缩`);
            return result;
        }

        // 3. 检查 gifsicle 能力
        const capabilities = await checkGifsicleCapabilities();
        if (!capabilities) {
            console.log(`[错误] gifsicle 不可用，请安装: scoop install gifsicle`);
            return result;
        }
        console.log(`[工具] gifsicle ${capabilities.version}`);

        // 4. 分析原图
        const analysis = await analyzeGifWithGifsicle(filePath);
        if (analysis.success) {
            const lines = analysis.output.split('\n');
            for (const line of lines) {
                if (line.includes('logical screen') && line.includes('x')) {
                    console.log(`[尺寸] ${line.trim()}`);
                }
                if (line.includes('global color table')) {
                    const colorMatch = line.match(/(\d+)\s+colors/);
                    if (colorMatch) {
                        console.log(`[颜色] ${colorMatch[1]} 色`);
                    }
                }
                if (line.includes('images inside')) {
                    const frameMatch = line.match(/(\d+)\s+images/);
                    if (frameMatch) {
                        console.log(`[帧数] ${frameMatch[1]}`);
                    }
                }
            }
        }

        // 5. 尝试单遍最优压缩
        console.log(`[第1阶段] 单遍参数优化...`);
        const singlePassResult = await findOptimalCompression(filePath, originalSize);

        // 6. 尝试多遍压缩
        console.log(`[第2阶段] 多遍迭代优化...`);
        const multiPassBuffer = await multipassCompression(filePath, originalSize);

        // 7. 选择最佳结果
        let bestBuffer = singlePassResult.buffer;
        let bestSize = singlePassResult.size;

        if (multiPassBuffer) {
            const multiPassSize = multiPassBuffer.length;
            if (multiPassSize < bestSize) {
                bestBuffer = multiPassBuffer;
                bestSize = multiPassSize;
                console.log(`  [选择] 多遍压缩结果`);
            } else {
                console.log(`  [选择] 单遍压缩结果`);
            }
        }

        // 8. 验证结果
        if (!bestBuffer || bestSize >= originalSize) {
            console.log(`[结果] 文件已是最优大小，无需压缩`);
            console.log(`  - 原始: ${formatFileSize(originalSize)}`);
            console.log(`  - 最佳: ${formatFileSize(bestSize)}`);
            console.log(`  - 状态: 已是最优`);
            return result;
        }

        // 9. 保存结果
        await fs.writeFile(filePath, bestBuffer);

        // 10. 计算并输出结果
        result.savedBytes = originalSize - bestSize;
        result.ratio = (result.savedBytes / originalSize) * 100;
        result.success = true;

        console.log(`[成功] 压缩完成！`);
        console.log(`  - 原始大小: ${formatFileSize(originalSize)}`);
        console.log(`  - 压缩后大小: ${formatFileSize(bestSize)}`);
        console.log(`  - 节省空间: ${formatFileSize(result.savedBytes)} (${result.ratio.toFixed(2)}%)`);

        if (result.ratio < 1) {
            console.log(`  - ⚠️  压缩率极低，可能已达到理论极限`);
        }

        console.log(`${'='.repeat(50)}`);

        return result;

    } catch (error) {
        console.error(`\n[失败] 处理文件出错:`, error.message);
        console.log(`${'='.repeat(50)}`);
        return result;
    }
}

/**
 * 递归遍历目录
 */
async function traverseDirectory(dirPath, fileCallback) {
    try {
        const items = await fs.readdir(dirPath, { withFileTypes: true });

        for (const item of items) {
            const fullPath = path.join(dirPath, item.name);

            if (item.isDirectory()) {
                await traverseDirectory(fullPath, fileCallback);
            } else if (item.isFile()) {
                const ext = path.extname(item.name).toLowerCase();
                const isGifByExt = ext === '.gif';

                if (isGifByExt || await isValidGif(fullPath)) {
                    await fileCallback(fullPath);
                }
            }
        }
    } catch (error) {
        console.error(`[遍历失败] 目录 ${dirPath}:`, error.message);
    }
}

/**
 * 主函数
 */
async function main() {
    const args = process.argv.slice(2);
    if (args.length === 0) {
        console.log('使用方法: node max-gif-compress.js <目录路径>');
        console.log('示例: node max-gif-compress.js ./images');
        console.log('\n需要: gifsicle (scoop install gifsicle)');
        process.exit(1);
    }

    // 验证目标目录
    const targetDir = path.resolve(args[0]);
    try {
        await fs.access(targetDir);
    } catch (error) {
        console.error(`[错误] 目录不存在或无访问权限: ${targetDir}`);
        process.exit(1);
    }

    // 检查 gifsicle
    try {
        execSync('gifsicle --version', { stdio: 'ignore' });
    } catch (error) {
        console.error('[错误] gifsicle 未安装，请执行: scoop install gifsicle');
        process.exit(1);
    }

    // 初始化统计
    let processedCount = 0;
    let successCount = 0;
    let totalSavedBytes = 0;
    const startTime = Date.now();

    console.log('\n' + '='.repeat(50));
    console.log('     GIF 最大无损压缩脚本 v1.0     ');
    console.log('='.repeat(50));
    console.log(`目标目录: ${targetDir}`);
    console.log(`开始时间: ${new Date().toLocaleString()}`);
    console.log('='.repeat(50) + '\n');

    // 遍历处理
    await traverseDirectory(targetDir, async (filePath) => {
        processedCount++;

        console.log(`\n[进度 ${processedCount}] ${path.relative(targetDir, filePath)}`);
        const compressResult = await compressGif(filePath);

        if (compressResult.success) {
            successCount++;
            totalSavedBytes += compressResult.savedBytes;
        }
    });

    // 输出最终结果
    const elapsedTime = ((Date.now() - startTime) / 1000).toFixed(2);
    console.log('\n' + '='.repeat(50));
    console.log('          处理完成统计           ');
    console.log('='.repeat(50));
    console.log(`总耗时: ${elapsedTime} 秒`);
    console.log(`扫描文件数: ${processedCount}`);
    console.log(`成功压缩数: ${successCount}`);
    console.log(`跳过/失败数: ${processedCount - successCount}`);
    console.log(`累计节省空间: ${formatFileSize(totalSavedBytes)}`);

    if (successCount > 0) {
        const avgSaved = totalSavedBytes / successCount;
        console.log(`平均每文件节省: ${formatFileSize(avgSaved)}`);
    }

    console.log(`结束时间: ${new Date().toLocaleString()}`);
    console.log('='.repeat(50));
}

// 脚本入口
if (require.main === module) {
    main().catch((err) => {
        console.error('脚本执行失败:', err.message);
        process.exit(1);
    });
}

module.exports = {
    compressGif,
    traverseDirectory,
    isValidGif
};