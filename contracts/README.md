## Foundry

**Foundry is a blazing fast, portable and modular toolkit for Ethereum application development written in Rust.**

Foundry consists of:

- **Forge**: Ethereum testing framework (like Truffle, Hardhat and DappTools).
- **Cast**: Swiss army knife for interacting with EVM smart contracts, sending transactions and getting chain data.
- **Anvil**: Local Ethereum node, akin to Ganache, Hardhat Network.
- **Chisel**: Fast, utilitarian, and verbose solidity REPL.

## Documentation

https://book.getfoundry.sh/

## Usage

### Build

```shell
$ forge build
```

### Test

```shell
$ forge test
```

### Format

```shell
$ forge fmt
```

### Gas Snapshots

```shell
$ forge snapshot
```

### Anvil

```shell
$ anvil
```

### 主网部署（Mainnet Deployment）

在项目根目录用 `pnpm demo:deploy` 预览。预览不读取私钥（Private Key），不广播交易。
用户确认费用后，实盘入口要求 `--live` 和本阶段授权 `SEALPAY_APPROVAL=deploy` 同时生效。
脚本向部署节点读取主网链标识（Chain ID）和燃料单价（Gas Price），将以 wei 计的实时报价传给
`--legacy --with-gas-price`。网络必须为 BSC 主网（56），单价必须大于零且不超过 0.1 Gwei。
部署本身只支付 BNB。入池与付款需要单独确认。

### Cast

```shell
$ cast <subcommand>
```

### Help

```shell
$ forge --help
$ anvil --help
$ cast --help
```
