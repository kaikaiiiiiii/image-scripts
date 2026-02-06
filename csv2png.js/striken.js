const bossextra = 1.25
const TEST_ROUNDS = 1000

function test(minionNumber, attackCounts, gemLevel, isBoss, rounds) {

    function update() {
        const attackPower = 10000
        let round = 0, bossbonus = isBoss ? bossextra : 1
        let pawns = Array.from({ length: minionNumber }, () => ({ hp: attackCounts * attackPower, stack: 0 }))

        while (pawns.length > 0) {
            round++
            const random = Math.floor(Math.random() * pawns.length)
            pawns.forEach(p => p.hp -= bossbonus * (attackPower + p.stack * (80 + gemLevel)))
            pawns[random].stack += 1
            pawns = pawns.filter(p => p.hp > 0) // 叠层与伤害同时发生，因当前次攻击致死导致此次叠层浪费是可能的
        }

        return round
    }

    return new Array(rounds).fill(0).map(() => update())
}

const minions = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 30, 50, 75, 100]
const gemLevels = [120, 150]

console.log(`minion, attack, gem, avg, increase%`)

gemLevels.forEach(gemLevel => {
    minions.forEach(minionNumber => {
        process.stderr.write(`Processing minion number: ${minionNumber}\n`)
        for (let attack = 10; attack <= 1000; attack += 10) {
            const rounds = test(minionNumber, attack, gemLevel, false, TEST_ROUNDS)
            const avg = rounds.reduce((a, b) => a + b) / rounds.length
            const increase = (attack - avg) / avg * 100
            console.log(` ${minionNumber},  ${attack},  ${gemLevel},  ${avg.toFixed(3)},  ${increase.toFixed(2)}`)
        }
    })

})

for (let gemLevel = 100; gemLevel <= 150; gemLevel += 10) {
    for (let attack = 10; attack <= 1000; attack += 10) {
        const rounds = test(1, attack, gemLevel, true, TEST_ROUNDS)
        const avg = rounds.reduce((a, b) => a + b) / rounds.length
        const increase = (attack - avg) / avg * 100
        console.log(` boss,  ${attack},  ${gemLevel},  ${avg.toFixed(3)},  ${increase.toFixed(2)}`)
    }
}