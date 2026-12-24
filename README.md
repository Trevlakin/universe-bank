# universe-bank
## Deploys

Railway builds and deploys every merge to `main` automatically (service `universe-bank`, project "Universe bank"). If a merge does not show up live, open the service in Railway and use "Deploy latest commit".

## Mind movie

The movie lives in `movie-parts/` because GitHub refuses files over 100 MB. The server joins the parts into `site/movie.mp4` on boot. To replace it: delete the old parts, run `split -b 45M -d -a 2 new.mp4 movie-parts/movie.mp4.`, and bump `movie.mp4?v=` in `site/index.html`.
