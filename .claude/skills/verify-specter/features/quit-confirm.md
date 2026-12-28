# 終了の確認

cmd+q などで終了するとき、動いているセッションがあれば確認ダイアログを1つ出す機能です。

## Sub-features

- 判定: ペインの前面のプロセスグループにシェルとlogin以外のプロセスがあれば、動いているとみなす。`confirm-close-surface`の判定とのORで決める。
- キー: Return、テンキーのEnter、Escはキャンセル。cmdを伴うキーとキーリピートは無視する。「終了」はクリックで押す。
- 2回目の終了要求: ダイアログの表示中は断る。

## How to get to it (user POV)

ペインで`sleep 600`などを動かし、cmd+qを押す。

## Driving it with verify-specter

- キーと判定: `scripts/quitconfirm.sh`と`scripts/quitconfirm_revert.sh`。`run.sh`に入っている。
- 実物のダイアログ: `python3 scripts/quit_confirm_live.py --out <DIR> --app <.app> [--claude]`。試験用bundleを背面で起動する。終わったら`test_bundle.sh unregister`を流す。

## Gotchas

- 背面の試験用appにはpid宛てのキーイベントが届かない。キーの確認はquitconfirmのテストで行う。
- `applicationShouldTerminate`の中でダイアログを待つと、2回目の`terminate:`でAppKitが問い合わせずに終了する。ダイアログはその外で出す。
- Quick Terminalと最小化した窓は台本に入っていない。
