import { BrowserProvider, Contract, getAddress, isError, type Eip1193Provider } from "ethers";
import { useEffect, useState } from "react";
import { api, type Deployment } from "./api";

type Injected = Eip1193Provider & {
  on(event: string, listener: () => void): void;
  removeListener(event: string, listener: () => void): void;
};
declare global { interface Window { ethereum?: Injected } }

export function message(error: unknown): string {
  if (isError(error, "ACTION_REJECTED") || (error as {code?: number})?.code === 4001) {
    return "Отклонено в кошельке.";
  }
  return error instanceof Error ? error.message : "Не удалось выполнить запрос.";
}

export function useWallet() {
  const [injected, setInjected] = useState<Injected | undefined>(() => window.ethereum);
  const [wallet, setWallet] = useState({ address: "", chainId: 0 });
  const [error, setError] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    function announce(event: Event) {
      const { info, provider } = (event as CustomEvent).detail;
      if (info.rdns === "io.metamask") setInjected(provider);
    }
    window.addEventListener("eip6963:announceProvider", announce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    return () => window.removeEventListener("eip6963:announceProvider", announce);
  }, []);

  useEffect(() => {
    if (!injected) return;
    let generation = 0;
    async function read() {
      const current = ++generation;
      setWallet({ address: "", chainId: 0 });
      try {
        const [accounts, chain] = await Promise.all([
          injected!.request({ method: "eth_accounts" }) as Promise<string[]>,
          injected!.request({ method: "eth_chainId" }) as Promise<string>,
        ]);
        if (generation === current) {
          setWallet({ address: accounts[0] ? getAddress(accounts[0]) : "", chainId: Number(BigInt(chain)) });
          setError("");
        }
      } catch (e) { if (generation === current) setError(message(e)); }
    }
    void read();
    injected.on("accountsChanged", read);
    injected.on("chainChanged", read);
    return () => {
      generation++;
      injected.removeListener("accountsChanged", read);
      injected.removeListener("chainChanged", read);
    };
  }, [injected, version]);

  async function connect() {
    if (!injected) { setError("Откройте страницу в браузере с расширением MetaMask."); return; }
    setConnecting(true);
    try {
      await injected.request({ method: "eth_requestAccounts" });
      setVersion(v => v + 1);
    } catch (e) { setError(message(e)); }
    finally { setConnecting(false); }
  }

  async function checkedSigner(expected: Deployment) {
    const dep = await api<Deployment>("deployment");
    if (!injected || !wallet.address) throw new Error("Подключите MetaMask.");
    if (dep.chainId !== expected.chainId || dep.address !== expected.address || dep.blockHash !== expected.blockHash) {
      throw new Error("Контракт обновился. Обновите ленту.");
    }
    const provider = new BrowserProvider(injected);
    if ((await provider.getNetwork()).chainId !== BigInt(dep.chainId)) {
      throw new Error(`Выберите в кошельке сеть с chain ID ${dep.chainId}.`);
    }
    const block = await provider.getBlock(dep.blockNumber);
    if (block?.hash !== dep.blockHash) throw new Error("RPC кошелька и API видят разные сети. Проверьте адрес RPC.");
    const [active] = await injected.request({ method: "eth_accounts" }) as string[];
    if (!active || getAddress(active) !== wallet.address) throw new Error("Аккаунт изменился. Повторите действие с выбранного адреса.");
    return provider.getSigner(wallet.address);
  }
  async function signedContract(dep: Deployment) {
    return new Contract(dep.address, dep.abi, await checkedSigner(dep));
  }
  return { ...wallet, error, connect, connecting, signedContract, checkedSigner };
}
