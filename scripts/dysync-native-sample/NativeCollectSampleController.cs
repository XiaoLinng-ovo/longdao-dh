using dy.net.job;
using dy.net.model.entity;
using dy.net.model.response;
using dy.net.service;
using dy.net.utils;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Newtonsoft.Json;
using System.Net;

namespace dy.net.Controllers
{
    [ApiController]
    [Authorize]
    [Route("api/native-collect-sample")]
    public class NativeCollectSampleController : ControllerBase
    {
        private static readonly SemaphoreSlim RunLock = new(1, 1);

        public class SampleRequest
        {
            public string AccountId { get; set; } = "";
            public List<string> AwemeIds { get; set; } = new();
            public bool AllowUnmatchedNativeSample { get; set; }
        }

        [HttpPost]
        public async Task<IActionResult> Run([FromBody] SampleRequest request,
            [FromServices] DouyinCookieService accounts,
            [FromServices] DouyinCommonService common)
        {
            if (HttpContext.Connection.RemoteIpAddress == null ||
                !IPAddress.IsLoopback(HttpContext.Connection.RemoteIpAddress))
                return StatusCode(403);
            if (request.AwemeIds == null || request.AwemeIds.Count == 0 ||
                request.AwemeIds.Count > 5000 || request.AwemeIds.Any(id =>
                    string.IsNullOrEmpty(id) || id.Length < 10 || id.Length > 25 ||
                    id.Any(c => c < '0' || c > '9')))
                return BadRequest(new { error = "A bounded list of exact video IDs is required." });
            if (!await RunLock.WaitAsync(0))
                return Conflict(new { error = "A native sample is already running." });
            try
            {
                var all = await accounts.GetAllAsync();
                if (all.Any(account => account.Status == 1))
                    return Conflict(new { error = "Disable scheduled account sync before sampling." });
                var saved = all.SingleOrDefault(account => account.Id == request.AccountId);
                if (saved == null || string.IsNullOrWhiteSpace(saved.Cookies) ||
                    string.IsNullOrWhiteSpace(saved.SavePath))
                    return BadRequest(new { error = "Account authorization and native save path are required." });

                // Use in-memory snapshots: never persist authorization or sync switches here.
                var account = JsonConvert.DeserializeObject<DouyinCookie>(JsonConvert.SerializeObject(saved));
                var config = JsonConvert.DeserializeObject<AppConfig>(JsonConvert.SerializeObject(common.GetConfig()));
                account.DownCollect = true;
                account.UseCollectFolder = false;
                account.DownFavorite = account.DownFollowd = account.DownMix = account.DownSeries = false;
                config.BatchCount = 1;
                config.OnlySyncNew = true;
                config.DownImageVideo = config.DownImage = config.DownMp3 = false;
                config.DownDynamicVideo = config.KeepDynamicVideo = false;
                config.FullFollowedTitleTemplate = "";
                config.ActiveCollectStorageRootIndex = 0;
                config.StorageExpansionRoots = "[]";

                using var job = new SampleCollectJob(HttpContext.RequestServices,
                    request.AwemeIds.ToHashSet(StringComparer.Ordinal), request.AllowUnmatchedNativeSample);
                await job.Run(account, config, HttpContext.RequestAborted);
                return Ok(new
                {
                    nativeListAvailable = job.ListAvailable,
                    upstreamStatus = job.UpstreamStatus,
                    nativeListCount = job.ListCount,
                    listedVideoIds = job.ListedIds,
                    listedMedia = job.ListedMedia,
                    matchedVideoIds = job.MatchedIds,
                    selectedVideoIds = job.SelectedIds,
                    downloadLimit = 1,
                    scheduledSyncEnabled = false
                });
            }
            finally { RunLock.Release(); }
        }

        private sealed class SampleCollectJob : DouyinCollectSyncJob
        {
            private readonly HashSet<string> allowed;
            private readonly bool allowUnmatched;
            public bool ListAvailable { get; private set; }
            public int? UpstreamStatus { get; private set; }
            public int ListCount { get; private set; }
            public List<string> MatchedIds { get; private set; } = new();
            public List<string> ListedIds { get; private set; } = new();
            public List<string> SelectedIds { get; private set; } = new();
            public List<object> ListedMedia { get; private set; } = new();

            public SampleCollectJob(IServiceProvider services, HashSet<string> allowed, bool allowUnmatched) : base(
                services.GetRequiredService<DouyinCookieService>(),
                services.GetRequiredService<DouyinHttpClientService>(),
                services.GetRequiredService<DouyinVideoService>(),
                services.GetRequiredService<DouyinCommonService>(),
                services.GetRequiredService<DouyinFollowService>(),
                services.GetRequiredService<DouyinMergeVideoService>(),
                services.GetRequiredService<DouyinCollectCateService>())
            { this.allowed = allowed; this.allowUnmatched = allowUnmatched; }

            public async Task Run(DouyinCookie account, AppConfig config, CancellationToken cancellation)
            {
                await DouyinSyncRequestGate.EnterAsync(account.Id, cancellation);
                try { await ProcessSyncUserCookie(account, config, cancellation); }
                finally { DouyinSyncRequestGate.Exit(account.Id); }
            }

            protected override async Task<DouyinVideoInfoResponse> FetchVideoData(
                DouyinCookie account, string cursor, DouyinFollowed followed, DouyinCollectCate cate)
            {
                var data = await base.FetchVideoData(account, cursor, followed, cate);
                ListAvailable = data?.AwemeList != null;
                UpstreamStatus = data?.StatusCode;
                ListCount = data?.AwemeList?.Count ?? 0;
                ListedIds = data?.AwemeList?.Select(video => video.AwemeId).ToList() ?? new List<string>();
                ListedMedia = data?.AwemeList?.Select(video => (object)new
                {
                    videoId = video.AwemeId,
                    imageCount = video.Images?.Count ?? 0,
                    videoBitrateCount = video.Video?.BitRate?.Count ?? 0
                }).ToList() ?? new List<object>();
                if (data == null) return null;
                // Keep native fetching/downloading; prefer one known catalogue video.
                data.HasMore = 0;
                var regularVideos = (data.AwemeList ?? new List<Aweme>()).Where(video =>
                    data.StatusCode == 0 && video.Video?.BitRate?.Any(rate =>
                        rate?.PlayAddr?.UrlList?.Any(url => !string.IsNullOrWhiteSpace(url)) == true) == true).ToList();
                data.AwemeList = regularVideos.Where(video => allowed.Contains(video.AwemeId)).Take(1).ToList();
                MatchedIds = data.AwemeList.Select(video => video.AwemeId).ToList();
                if (data.AwemeList.Count == 0 && allowUnmatched)
                    data.AwemeList = regularVideos.Take(1).ToList();
                SelectedIds = data.AwemeList.Select(video => video.AwemeId).ToList();
                return data;
            }
        }
    }
}
