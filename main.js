import {
  createPublicClient,
  encodeAbiParameters,
  encodeFunctionData,
  formatEther,
  getAddress,
  http,
  isAddress,
  parseAbi,
  parseUnits,
} from 'viem';
import { onWalletChange, sendTransactions } from '@aboutcircles/miniapp-sdk';

const HUB_ADDRESS = '0xc12C1E50ABB450d6205Ea2C3Fa861b3B834d13e8';
const FAUCET_ADDRESS = getAddress('0xbBD0173aafB8b52d6910DD3836dCFE85fc25CA8a');
const TOKEN_AVATAR_ADDRESS = getAddress('0xc19bc204eb1c1d5b3fe500e5e5dfabab625f286c');
const TOKEN_ID = BigInt(TOKEN_AVATAR_ADDRESS);
const RPC_URL = 'https://rpc.aboutcircles.com/';
const CAP = 10n ** 18n;
const PRICE = 10n ** 16n;

const hubAbi = parseAbi([
  'function isHuman(address avatar) view returns (bool)',
  'function isTrusted(address truster, address trustee) view returns (bool)',
  'function balanceOf(address account, uint256 id) view returns (uint256)',
  'function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes data)',
]);

const connectionBadgeEl = document.getElementById('connectionBadge');
const resultEl = document.getElementById('result');
const claimBtn = document.getElementById('claimBtn');
const crcAmountInput = document.getElementById('crcAmount');
const recipientInput = document.getElementById('recipient');
const estimateHintEl = document.getElementById('estimateHint');

let connectedAddress = null;

function getClient() {
  return createPublicClient({
    transport: http(RPC_URL),
  });
}

function showResult(type, text) {
  resultEl.className = `result ${type} show`;
  resultEl.innerHTML = text;
}

function setStatus() {
  if (connectedAddress) {
    connectionBadgeEl.className = 'connection-badge connected';
    connectionBadgeEl.textContent = 'Connected';
  } else {
    connectionBadgeEl.className = 'connection-badge disconnected';
    connectionBadgeEl.textContent = 'Not connected';
  }
  claimBtn.disabled = !connectedAddress;
}

function decodeError(error) {
  if (!error) return 'Unknown error';
  if (typeof error === 'string') return error;
  if (error.shortMessage) return error.shortMessage;
  if (error.message) return error.message;
  return String(error);
}

function updateEstimatedPayout() {
  const raw = crcAmountInput.value.trim();
  if (!raw || raw === '0') {
    estimateHintEl.textContent = 'Estimated payout: 0 xDAI';
    return;
  }

  try {
    const value = parseUnits(raw, 18);
    const amountOut = value * PRICE / CAP;
    estimateHintEl.textContent = `Estimated payout: ${formatAmount(amountOut)} xDAI`;
  } catch {
    estimateHintEl.textContent = 'Estimated payout: invalid CRC amount';
  }
}

function formatAmount(amountWei, maxDecimals = 4) {
  const raw = formatEther(amountWei);
  const [whole, frac = ''] = raw.split('.');
  const trimmed = frac.slice(0, maxDecimals).replace(/0+$/, '');
  return trimmed.length > 0 ? `${whole}.${trimmed}` : whole;
}

async function submitClaim() {
  if (!connectedAddress) {
    showResult('error', 'Connect a wallet in the host app first.');
    return;
  }

  const crcAmountRaw = crcAmountInput.value.trim();
  const recipientRaw = recipientInput.value.trim();

  let value;
  try {
    value = parseUnits(crcAmountRaw, 18);
    if (value <= 0n) throw new Error('Amount must be greater than 0.');
  } catch {
    showResult('error', 'Invalid CRC amount.');
    return;
  }

  let recipientData = '0x';
  if (recipientRaw) {
    if (!isAddress(recipientRaw)) {
      showResult('error', 'Recipient must be a valid address.');
      return;
    }
    recipientData = encodeAbiParameters([{ type: 'address' }], [getAddress(recipientRaw)]);
  }

  claimBtn.disabled = true;
  showResult('pending', 'Requesting claim transaction approval...');

  try {
    const client = getClient();

    const [trusted, balance] = await Promise.all([
      client.readContract({
        address: HUB_ADDRESS,
        abi: hubAbi,
        functionName: 'isTrusted',
        args: [FAUCET_ADDRESS, TOKEN_AVATAR_ADDRESS],
      }),
      client.readContract({
        address: HUB_ADDRESS,
        abi: hubAbi,
        functionName: 'balanceOf',
        args: [connectedAddress, TOKEN_ID],
      }),
    ]);

    if (!trusted) {
      showResult('error', 'Selected token avatar is not trusted by this faucet.');
      return;
    }

    if (balance < value) {
      showResult(
        'error',
        `Insufficient CRC balance for this token. Available: ${formatAmount(balance)} CRC, requested: ${crcAmountRaw} CRC.`
      );
      return;
    }

    const data = encodeFunctionData({
      abi: hubAbi,
      functionName: 'safeTransferFrom',
      args: [connectedAddress, FAUCET_ADDRESS, TOKEN_ID, value, recipientData],
    });

    const hashes = await sendTransactions([
      { to: HUB_ADDRESS, data, value: '0' },
    ]);

    showResult(
      'success',
      `Claim transaction sent:<br>${hashes
        .map((hash) => `<a href="https://gnosisscan.io/tx/${hash}" target="_blank">${hash}</a>`)
        .join('<br>')}`
    );
  } catch (error) {
    showResult('error', `Claim failed: ${decodeError(error)}`);
  } finally {
    claimBtn.disabled = false;
  }
}

claimBtn.addEventListener('click', submitClaim);
crcAmountInput.addEventListener('input', updateEstimatedPayout);

onWalletChange((address) => {
  try {
    connectedAddress = address ? getAddress(address) : null;
  } catch {
    connectedAddress = null;
  }
  setStatus();

  updateEstimatedPayout();
});

setStatus();
updateEstimatedPayout();
