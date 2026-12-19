import { useEffect, useRef, useState } from "react";
import { ShieldCheck } from "@phosphor-icons/react";

import { Button } from "./ui";

const POINTS = [
  {
    title: "仅限成年人使用",
    body: "应用可能用于访问成人向内容，请确认你已达到所在地法定成年年龄。",
  },
  {
    title: "仅下载合法授权内容",
    body: "请只下载你有权访问和保存的内容，不要传播侵权、违法或伤害他人的材料。",
  },
  {
    title: "本地工具，不提供内容",
    body: "应用不内置任何漫画内容，也不绕过付费墙；请遵守站点条款与所在地法律。",
  },
];

export function NoticeModal({ onAccept }: { onAccept: () => Promise<void> }) {
  const [accepting, setAccepting] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    buttonRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab") {
        event.preventDefault();
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  const handleAccept = async () => {
    setAccepting(true);
    try {
      await onAccept();
    } finally {
      setAccepting(false);
    }
  };

  return (
    <div className="modal-scrim" role="presentation">
      <div
        className="modal-panel notice-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="notice-title"
        aria-describedby="notice-desc"
      >
        <div className="notice-mark" aria-hidden="true">
          <ShieldCheck size={26} />
        </div>
        <p className="eyebrow">使用前请确认</p>
        <h2 className="modal-title" id="notice-title">
          这是一个本地漫画下载工具
        </h2>
        <p className="modal-desc" id="notice-desc">
          JMComic Desk 只提供解析、下载与归档界面，所有内容都来自你主动输入的来源。
        </p>
        <ol className="notice-list">
          {POINTS.map((point, index) => (
            <li key={point.title} className="notice-item">
              <span className="notice-num" aria-hidden="true">
                {String(index + 1).padStart(2, "0")}
              </span>
              <div>
                <h3>{point.title}</h3>
                <p>{point.body}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className="modal-footer">
          <p className="notice-footnote">继续即表示你已阅读并同意以上说明。</p>
          <Button
            ref={buttonRef}
            variant="primary"
            size="lg"
            loading={accepting}
            onClick={handleAccept}
          >
            我已了解并继续
          </Button>
        </div>
      </div>
    </div>
  );
}
