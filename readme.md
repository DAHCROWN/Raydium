# Raydium SDK Example (Solana)

This repository provides example code for interacting with the [Raydium](https://raydium.io/) SDKs (both v1 and v2) on the Solana blockchain. It is intended as an educational resource for developers looking to understand and experiment with Raydium's DeFi protocols using TypeScript/Node.js.

## Features

- **Raydium v1 and v2 SDK integration**
- Example swap and liquidity pool operations
- Utility classes for managing Solana transactions
- DTOs and interfaces for easy extension

## Getting Started

### Prerequisites

- Node.js (v16+ recommended)
- Yarn or npm

### Installation

```bash
npm install
# or
yarn install
```

### Project Structure

- `raydium/helpers.ts` — Core utilities and swap logic using Raydium SDKs
- `raydium/service.ts` — Example service layer for buy/sell operations
- `raydium/lib/interfaces.ts` — TypeScript interfaces for swap configuration
- `raydium/v2/config.ts` — Raydium v2-specific logic and helpers
- `raydium/dto/dto.ts` — DTOs and stubs for required types

### Example Usage

#### 1. Swap Tokens

```typescript
import { RaydiumSwap } from "./raydium/helpers";
import { RaydiumSwapConfig } from "./raydium/lib/interfaces";

const swap = new RaydiumSwap("<RPC_URL>", "<WALLET_PRIVATE_KEY>");
const swapConfig: RaydiumSwapConfig = {
	executeSwap: true,
	useVersionedTransaction: true,
	tradeAmount: 1.0, // amount in tokens
	inMintAddress: "<TOKEN_MINT_IN>",
	outMintAddress: "<TOKEN_MINT_OUT>",
	maxLamports: 100000,
	direction: "in",
	maxRetries: 5,
	feeDestAddress: "<FEE_RECEIVER_ADDRESS>",
	feeMint: "<TOKEN_MINT_IN>",
	feePercentage: 0.3,
	slippage: 0.5,
	feeType: "sol",
};

swap.swap(swapConfig).then(console.log).catch(console.error);
```

#### 2. Use the Service Layer

```typescript
import { RaydiumExchangeService } from "./raydium/service";
import { BuyRequestDTO } from "./raydium/dto/dto";

const service = new RaydiumExchangeService(/* configService */);
const buyRequest: BuyRequestDTO = {
	amount: 1.0,
	userPrivateKey: "<PRIVATE_KEY>",
	inMintAddress: "<TOKEN_MINT_IN>",
	outMintAddress: "<TOKEN_MINT_OUT>",
	swapFeesPercentage: 0.3,
	slippage: 0.5,
};

service.Buy(buyRequest).then(console.log).catch(console.error);
```

## Notes

- This code is for educational and demonstration purposes only. **Do not use in production without proper review and security checks.**
- Some DTOs and interfaces are stubs for demonstration and may need to be adapted for your use case.
- You will need to provide your own Solana RPC endpoint and wallet private key for real transactions.