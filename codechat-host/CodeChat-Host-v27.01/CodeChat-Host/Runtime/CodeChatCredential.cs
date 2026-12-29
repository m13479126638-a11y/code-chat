namespace CodeChat.Host;

/// <summary>
/// 内嵌于 EXE 的固定内部通讯凭证（编译进程序集，运行时永不随机更换）。
/// C# 壳端代理与 Python CodeChat 后端共用此凭证完成内部通讯，避免每次启动随机密钥轮换导致的握手失败、404/403 互踢。
/// </summary>
internal static class CodeChatCredential
{
    internal const string Value = "81ee3a39f4e5a7c2fe4840a2bb2046697d69b9cbdbf29bb6962db152f434abdb";
}
